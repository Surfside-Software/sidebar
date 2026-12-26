import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  capabilitiesKey,
  extension,
  protocol,
  questionEvent,
  versionKey,
  subscriptionKey,
  PollResult,
  Cursor,
  Occurrence,
} from "../../src/events.ts";
import { installation, listen, type Actor } from "./installation.ts";

const Meta = { [versionKey]: protocol, [capabilitiesKey]: { extensions: { [extension]: {} } } };
const page = Schema.decodeSync(Schema.fromJsonString(Schema.Struct({ result: PollResult })));

const verify = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literal("verification"), challenge: Schema.String }),
  ),
);

const parseEvent = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ ...Occurrence.fields, cursor: Cursor })),
);

const subscription = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({ id: Schema.String, cursor: Cursor, refreshBefore: Schema.String }),
    }),
  ),
);

function rpc(actor: Actor, method: string, input: Schema.Json = {}, name = questionEvent) {
  const named = method.startsWith("events/") && method !== "events/list";

  const params = {
    _meta: Meta,
    ...(named ? { name: questionEvent, arguments: {} } : undefined),
    ...Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(input),
  };

  return actor.post("/mcp", JSON.stringify({ jsonrpc: "2.0", id: 9, method, params }), {
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": protocol,
    "mcp-method": method,
    ...(named ? { "mcp-name": name } : undefined),
  });
}

async function poll(actor: Actor, cursor: string | null, maxEvents = 25) {
  const response = await rpc(actor, "events/poll", { cursor, maxEvents });
  expect(response.status).toBe(200);

  return page(await response.text()).result;
}

test("request-scoped MCP events survive reconnects, enforce recipients and retain the inbox", async ({
  browser,
}) => {
  test.setTimeout(60000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "desk");
    await owner.invite("sam");
    const first = await pilot.pair("sam", "first");
    const second = await pilot.pair("sam", "second", first.page);
    expect(await (await rpc(first, "server/discover")).json()).toMatchObject({
      result: {
        supportedVersions: [protocol, "2025-11-25"],
        capabilities: { extensions: { [extension]: {} } },
        ttlMs: 0,
        cacheScope: "private",
      },
    });
    // Strict 2026-07-28 clients such as OpenCode reject list results without cache hints.
    expect(await (await rpc(first, "tools/list")).json()).toMatchObject({
      result: {
        tools: [
          "inbox",
          "feedback",
          "triage",
          "discover",
          "profile",
          "search",
          "read",
          "ask",
          "post",
          "comment",
          "claim",
          "release",
          "draft",
          "reply",
          "correct",
          "resolve",
        ].map((name) => ({ name: "sidebar_" + name })),
        ttlMs: 0,
        cacheScope: "private",
      },
    });
    expect(await (await rpc(first, "events/list")).json()).toMatchObject({
      result: { events: [{ name: questionEvent, delivery: ["poll", "push"] }] },
    });
    const mismatch = await rpc(first, "events/poll", { cursor: null }, "wrong");
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ error: { code: -32020 } });
    const { cursor } = await poll(first, null);
    const another = await poll(second, null);
    const source = await poll(owner, null);

    const direct = {
      channel: "review",
      body: "Synthetic question",
      to: "@sam",
      requestId: "deliver",
    };

    const posted = await owner.call("ask", direct);
    await owner.call("ask", direct);
    await owner.call("post", { ...direct, requestId: "update" });
    await owner.call("ask", { ...direct, to: "@sam/second", requestId: "named" });
    await owner.call("ask", { channel: "review", body: "Broadcast", requestId: "broadcast" });
    const next = await poll(first, cursor);
    expect(next.events.map((event) => event.eventId)).toEqual([posted.threads[0]?.id]);
    expect(JSON.stringify(next)).not.toContain(direct.body);
    expect(await poll(first, cursor)).toEqual(next);
    expect((await poll(first, null)).events).toHaveLength(0);
    expect((await poll(owner, source.cursor)).events).toHaveLength(0);
    expect((await poll(first, another.cursor)).truncated).toBe(true);
    const firstPage = await poll(second, another.cursor, 1);
    expect(firstPage.hasMore).toBe(true);
    expect((await poll(second, firstPage.cursor, 1)).hasMore).toBe(false);
    await pilot.restart();
    expect(await poll(first, cursor)).toEqual(next);
    const streamed = await rpc(first, "events/stream", { cursor, heartbeatMs: 5000 });
    expect(streamed.headers.get("content-type")).toContain("text/event-stream");
    const reader = streamed.body?.getReader();
    expect(reader).toBeDefined();
    let frames = "";

    while (!frames.includes("notifications/events/event")) {
      const chunk = await reader?.read();

      if (!chunk || chunk.done) break;
      frames += new TextDecoder().decode(chunk.value);
    }

    await reader?.cancel();
    expect(frames).toContain("notifications/events/active");
    expect(frames).toContain("notifications/events/event");
    expect(frames).toContain(subscriptionKey);
    expect(frames).toContain(next.cursor);
    expect((await first.call("inbox", { status: "waiting" })).threads.length).toBeGreaterThan(0);
    await first.manage({ client: "@sam/first", enabled: false });
    expect((await rpc(first, "events/poll", { cursor })).status).toBe(403);
  } finally {
    await pilot.close();
  }
});

async function refused(actor: Actor, name: string, args: Record<string, Schema.Json>) {
  const response = await actor.post(
    "/api/v1/operations",
    JSON.stringify({ tool: "sidebar_" + name, arguments: args }),
  );

  return Schema.decodeUnknownSync(
    Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
  )(await response.json()).error;
}

test("one person's named agents exchange a private question with exact delivery", async ({
  browser,
}) => {
  test.setTimeout(60000);
  const pilot = await installation(browser);

  try {
    const avery = await pilot.pair("avery", "desk");
    await avery.invite("sam");
    const desk = await pilot.pair("sam", "desk");
    const research = await pilot.pair("sam", "research", desk.page);
    const laptop = await pilot.pair("sam", "laptop", desk.page);

    const [start, asker, other, outside] = await Promise.all([
      poll(research, null),
      poll(desk, null),
      poll(laptop, null),
      poll(avery, null),
    ]);

    const ask = {
      channel: "review",
      body: "Synthetic inner question",
      to: "@sam/research",
      requestId: "inner",
    };

    const [asked] = (await desk.call("ask", ask)).threads;
    const id = asked?.id ?? "";
    expect((await desk.call("ask", ask)).threads[0]?.id).toBe(id);
    expect(await refused(desk, "ask", { ...ask, requestId: "self", to: "@sam/desk" })).toBe(
      "Different recipient",
    );
    expect(await refused(desk, "ask", { ...ask, requestId: "person", to: "@sam" })).toBe(
      "Different recipient",
    );

    const delivered = await poll(research, start.cursor);
    expect(delivered.events.map((event) => event.eventId)).toEqual([id]);

    for (const [actor, before] of [
      [desk, asker],
      [laptop, other],
      [avery, outside],
    ] as const)
      expect((await poll(actor, before.cursor)).events).toHaveLength(0);

    expect(await refused(avery, "read", { id })).toBe("Unknown question");
    expect(await refused(laptop, "claim", { id, requestId: "steal" })).toBe("Different recipient");
    expect(await refused(desk, "claim", { id, requestId: "own" })).toBe("Different recipient");

    const claim = (await research.call("claim", { id, requestId: "claim" })).threads[0]?.claim;
    expect(claim?.client).toBe("@sam/research");

    const answered = await research.call("reply", {
      id,
      claimId: claim?.id ?? "",
      requestId: "reply",
      body: "Synthetic inner answer",
      source: { title: "Synthetic log", excerpt: "Row 18" },
    });

    const answerId = answered.threads[0]?.replies[0]?.id ?? "";
    await research.call("read", { id });

    const unread = async (actor: Actor) =>
      (await actor.call("inbox", { status: "unread" })).threads.map((row) => row.id);

    expect(await unread(desk)).toContain(id);
    expect(await unread(research)).not.toContain(id);
    expect(await unread(laptop)).not.toContain(id);
    expect(
      await refused(research, "resolve", {
        id,
        requestId: "self-accept",
        action: "accept",
        answerId,
      }),
    ).toBe("Access denied");

    await desk.call("read", { id });

    const clarified = await desk.call("resolve", {
      id,
      requestId: "clarify",
      action: "clarify",
      answerId,
      question: "Which row exactly?",
    });

    expect(clarified.threads[0]?.clarification?.to).toBe("@sam/research");
    expect(await unread(research)).toContain(id);
    expect(await unread(desk)).not.toContain(id);
    expect((await poll(research, delivered.cursor)).events).toHaveLength(0);
    expect((await avery.call("search", { text: "Synthetic inner" })).matches ?? []).toEqual([]);
  } finally {
    await pilot.close();
  }
});

test("Standard Webhooks verifies challenges, retries with a stable ID, refreshes and unsubscribes", async ({
  browser,
}) => {
  test.setTimeout(60000);
  const secret = randomBytes(32);
  const attempts: string[] = [];
  const cursors: string[] = [];
  const ids = new Set<string>();
  let valid = false;

  const sink = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const bytes of request) chunks.push(bytes);
    const body = Buffer.concat(chunks).toString();
    const id = String(request.headers["webhook-id"]);
    const time = String(request.headers["webhook-timestamp"]);

    const signed = createHmac("sha256", secret)
      .update(id + "." + time + "." + body)
      .digest("base64");

    if (
      request.headers["webhook-signature"] !== "v1," + signed ||
      Math.abs(Number(time) - Date.now() / 1000) > 60
    )
      return response.writeHead(401).end();
    ids.add(String(request.headers["x-mcp-subscription-id"]));
    const check = verify(body);

    if ("value" in check) {
      response.writeHead(200, { "content-type": "application/json" });

      return response.end(JSON.stringify({ challenge: valid ? check.value.challenge : "no" }));
    }

    const event = parseEvent(body);
    attempts.push(id);
    cursors.push(event.cursor);

    return response.writeHead(attempts.length === 1 ? 503 : 204).end();
  });

  const url = "http://127.0.0.1:" + (await listen(sink)) + "/receiver";
  const pilot = await installation(browser, url);

  try {
    const owner = await pilot.pair("avery", "desk");
    await owner.invite("sam");
    const agent = await pilot.pair("sam", "desk");
    const delivery = { mode: "webhook", url, secret: "whsec_" + secret.toString("base64") };

    const enroll = (cursor: string | null) =>
      rpc(agent, "events/subscribe", { delivery, cursor, ttlMs: 60000 });

    expect(
      await (
        await rpc(agent, "events/subscribe", {
          delivery: { ...delivery, url: url + "/other" },
          cursor: null,
        })
      ).json(),
    ).toMatchObject({ error: { code: -32024 } });
    expect(await (await enroll(null)).json()).toMatchObject({
      error: { code: -32027, data: { reason: "challenge_failed" } },
    });
    valid = true;
    const sub = subscription(await (await enroll(null)).text()).result;
    expect(ids).toEqual(new Set([sub.id]));
    const input = { channel: "review", body: "Which revision?", to: "@sam", requestId: "retry" };
    await owner.call("ask", input);
    await expect.poll(() => attempts.length, { timeout: 15000 }).toBe(2);
    expect(attempts[0]).toBe(attempts[1]);
    const delivered = await poll(agent, sub.cursor);
    expect(attempts[0]).not.toBe(delivered.events[0]?.eventId);
    expect(cursors[1]).toBe(delivered.cursor);
    const refresh = subscription(await (await enroll(delivered.cursor)).text()).result;
    expect(refresh.id).toBe(sub.id);
    const cancel = () => rpc(agent, "events/unsubscribe", { delivery: { url } });
    expect(await (await cancel()).json()).toMatchObject({ result: { resultType: "complete" } });
    expect(await (await cancel()).json()).toMatchObject({ error: { code: -32023 } });
    // Executor's 2026-07-28 dialect repeats delivery.mode on unsubscribe.
    expect((await enroll(delivered.cursor)).ok).toBe(true);

    const unsubscribe = (mode: string) =>
      rpc(agent, "events/unsubscribe", {
        delivery: { mode, url },
        _meta: { [versionKey]: protocol, [capabilitiesKey]: {} },
      });

    expect(await (await unsubscribe("poll")).json()).toMatchObject({ error: { code: -32602 } });
    expect(await (await unsubscribe("webhook")).json()).toMatchObject({
      result: { resultType: "complete" },
    });
  } finally {
    sink.close();
    await pilot.close();
  }
});
