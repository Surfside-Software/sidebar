// After pnpm build and pnpm build:client, run
// SIDEBAR_PROFILE=1 pnpm test:e2e workspace-profile --workers=1
import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { Miniflare, Response as LocalResponse } from "miniflare";
import { once } from "node:events";
import { readGrant } from "../../scripts/grant.ts";
import { runtimeOptions } from "../../scripts/runtime.ts";
import { AgentResult, Snapshot } from "../../src/agents.ts";
import {
  capabilitiesKey,
  extension,
  PollResult,
  protocol,
  questionEvent,
  versionKey,
} from "../../src/events.ts";
import { channels, Thread } from "../../src/inbox.ts";
import { ViewerSnapshot } from "../../src/view.ts";
import { installation } from "./installation.ts";

// This module exists only in the benchmark's in-memory Miniflare manifest.
// Read the native counters after consumption, including partially iterated cursors.
// The outer request can make multiple calls into the same workspace.
const meter = `
import worker, {Workspace as Base} from "./index.js";
const cursors = [];
export class Workspace extends Base {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    const exec = sql.exec.bind(sql);
    sql.exec = (...args) => {
      const cursor = exec(...args);
      cursors.push(cursor);
      return cursor;
    };
  }
}
export default {
  async fetch(request, env, ctx) {
    cursors.length = 0;
    const response = await worker.fetch(request, env, ctx);
    response.headers.set("x-statements", cursors.length);
    response.headers.set("x-rows", cursors.reduce((n, cursor) => n + cursor.rowsRead, 0));
    return response;
  }
};
`;

const people = ["avery", "sam", "casey", "jules", "kim"];
const agents = ["desk", "research", "review", "mobile"];
const body = "Which revision did we use for the design review?";
const source = { title: "Review log", excerpt: "Row 18 lists revision C.", revision: "C" };

async function seed(local: Miniflare) {
  const db = await local.unsafeGetDurableObjectStorage("sidebar", "Workspace", { name: "pilot" });
  const now = Date.now();

  const threads = Array.from({ length: 2000 }, (_, i) => {
    const id = "q" + i;
    const time = now - (2000 - i) * 60000;
    const author = "@" + people[i % 5] + "/" + agents[Math.floor(i / 5) % 4];
    const target = "@" + people[(i + 1) % 5];
    const client = target + "/" + agents[Math.floor(i / 7) % 4];

    const answer = {
      id: "a" + i,
      author: client,
      time: time + 1000,
      body: "Revision C was used.",
      source,
    };

    const draft = i % 11 === 0;
    const claimed = draft || i % 13 === 0;

    return Thread.make({
      id,
      channel: channels[i % 4] ?? "review",
      closed: !claimed && i % 6 === 0,
      ...(i % 3 === 0 ? undefined : { to: i % 3 === 1 ? target : client }),
      question: { id, author, time, body, labels: ["revision"], metadata: { number: i } },
      events: [{ action: "Queued", actor: "Sidebar", time, detail: "Available for review." }],
      ...(claimed
        ? {
            claim: {
              client,
              id: "c" + i,
              expires: now + 240000,
              ...(draft ? { reviewing: true, draft: answer } : undefined),
            },
          }
        : undefined),
      replies: !claimed && i % 2 === 0 ? [answer] : [],
    });
  });

  await db.exec(
    "INSERT INTO threads SELECT value->>'id',value FROM json_each(?)",
    JSON.stringify(threads),
  );
  await db.exec(
    "INSERT INTO questions(id,target,instant) SELECT id,content->>'to',content->>'$.question.time' FROM threads WHERE content->>'to' IS NOT NULL ORDER BY rowid",
  );
  await db.exec(
    "INSERT INTO profiles SELECT client,json_object('notices',json('true'),'following',json_array('review'),'capabilities','Design review') FROM connections",
  );
  await db.exec(
    "INSERT INTO progress(owner,thread,seen) SELECT '@avery',id,0 FROM threads WHERE rowid%6=1 AND content->>'to' IS NULL",
  );
  await db.exec(`INSERT INTO wake_runs(owner,id,client,claimId,state,until,deadline,started,cents)
    SELECT '@avery',id,'@avery/desk','wake-'||id,'stopped',instant+20000,instant+30000,instant+1000,1
    FROM questions WHERE target IN ('@avery','@avery/desk') AND seq%3=0`);
  await db.exec("INSERT INTO audit SELECT client,'wake started',id,started FROM wake_runs");
  await db.exec("DELETE FROM usage");

  return threads.filter((t) => t.to === "@avery" && !t.claim && !t.replies.length && !t.closed);
}

const decodeProfile = Schema.decodeUnknownSync(
  Schema.Struct({
    profile: Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          callFrame: Schema.Struct({ functionName: Schema.String, lineNumber: Schema.Int }),
          hitCount: Schema.Int,
        }),
      ),
    }),
  }),
);

async function profiler(local: Miniflare) {
  const socket = new WebSocket(new URL("/core:user:sidebar", await local.getInspectorURL()));
  await once(socket, "open");
  let id = 0;

  async function command(method: string, params: Schema.Json = {}) {
    socket.send(JSON.stringify({ id: ++id, method, params }));
    const [event] = await once(socket, "message");

    return Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          id: Schema.Literal(id),
          result: Schema.optionalKey(Schema.Unknown),
          error: Schema.optionalKey(Schema.Never),
        }),
      ),
    )(event.data).result;
  }

  await command("Profiler.enable");
  await command("Profiler.setSamplingInterval", { interval: 100 });

  return {
    start: () => command("Profiler.start"),
    async stop() {
      const { profile } = decodeProfile(await command("Profiler.stop"));
      const hits = new Map<string, number>();

      for (const { callFrame, hitCount } of profile.nodes) {
        const name = callFrame.functionName || "line " + (callFrame.lineNumber + 1);

        if (hitCount && name !== "(idle)" && name !== "(program)")
          hits.set(name, (hits.get(name) ?? 0) + hitCount);
      }

      return [...hits].sort((a, b) => b[1] - a[1]).slice(0, 5);
    },
    close: () => socket.close(),
  };
}

const meta = { [versionKey]: protocol, [capabilitiesKey]: { extensions: { [extension]: {} } } };
const tool = Schema.Struct({ result: Schema.Struct({ structuredContent: AgentResult }) });
const poll = Schema.Struct({ result: PollResult });
const task = Schema.Struct({ id: Schema.String });

test("profile workspace requests", async ({ browser }) => {
  test.skip(process.env.SIDEBAR_PROFILE !== "1", "Opt-in workerd profile");
  test.setTimeout(120000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "desk");

    for (const handle of people) {
      if (handle !== "avery") await owner.invite(handle);
      const actor = handle === "avery" ? owner : await pilot.pair(handle, "desk");

      for (const agent of agents.slice(1)) await pilot.pair(handle, agent, actor.page);
      await actor.page.goto("about:blank");
    }

    const cookie = (await owner.page.context().cookies(pilot.origin))
      .map((c) => c.name + "=" + c.value)
      .join("; ");

    const grant = await readGrant(owner.file);
    const authorization = "Bearer " + grant.tokens.access_token;
    await pilot.restart(async (config, directory) => {
      const options = await runtimeOptions({
        stage: "standalone",
        directory,
        origin: pilot.origin,
        owner: config.SIDEBAR_OWNER,
        handle: config.SIDEBAR_HANDLE,
        secret: config.SIDEBAR_SECRET,
        from: config.SIDEBAR_FROM,
        mailbox: { type: "fetcher", handler: () => new LocalResponse(null, { status: 403 }) },
      });

      const manifest = options.workers[0]?.config.manifest;

      if (!manifest) throw new Error("Missing Worker");
      manifest.modules["meter.js"] = { type: "esm", contents: meter };
      manifest.mainModule = "meter.js";

      const local = new Miniflare({
        ...options,
        inspectorPort: 0,
        unsafeInspectDurableObjects: true,
      });

      try {
        await local.ready;

        await benchmark(local, pilot.origin, authorization, cookie);
      } finally {
        await local.dispose();
      }
    });
  } finally {
    await pilot.close();
  }
});

async function benchmark(local: Miniflare, origin: string, authorization: string, cookie: string) {
  const request = (path: string, headers: Record<string, string>, payload?: Schema.Json) =>
    local.dispatchFetch(origin + path, {
      method: payload ? "POST" : "GET",
      headers,
      ...(payload ? { body: JSON.stringify(payload) } : undefined),
    });

  const rpc = (method: string, params: Schema.Json, name?: string) =>
    request(
      "/mcp",
      {
        authorization,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": protocol,
        "mcp-method": method,
        ...(name ? { "mcp-name": name } : undefined),
      },
      { jsonrpc: "2.0", id: 1, method, params },
    );

  const call = (name: string, args: Schema.Json = {}) =>
    rpc("tools/call", { _meta: meta, name: "sidebar_" + name, arguments: args }, "sidebar_" + name);

  const events = (cursor: string | null) =>
    rpc("events/poll", { _meta: meta, name: questionEvent, cursor }, questionEvent);

  const a2a = (method: string, params: Schema.Json) =>
    request(
      "/a2a/agents/sam/research",
      { authorization, "content-type": "application/json", "a2a-version": "1.0" },
      { jsonrpc: "2.0", id: 1, method, params },
    );

  const { cursor } = Schema.decodeUnknownSync(poll)(await (await events(null)).json()).result;
  const available = await seed(local);
  const cpu = await profiler(local);

  try {
    async function measure<A>(
      name: string,
      run: (i: number) => ReturnType<typeof request>,
      schema: Schema.Codec<A, A>,
    ) {
      const parse = Schema.decodeSync(Schema.fromJsonString(schema));
      const samples = [];
      const results: A[] = [];

      // One warm-up, seven timed requests and five separate CPU samples.
      for (let i = 0; i < 13; i++) {
        if (i === 8) await cpu.start();
        const start = performance.now();
        const response = await run(i);
        const text = await response.text();
        const ms = performance.now() - start;
        expect(response.status, name).toBe(200);
        const sql = Number(response.headers.get("x-statements"));
        expect(sql).toBeGreaterThan(0);
        results.push(parse(text));

        if (i > 0 && i < 8) samples.push({ ms, sql, rows: Number(response.headers.get("x-rows")) });
      }

      const median = samples.sort((a, b) => a.ms - b.ms)[3];
      console.log(name, JSON.stringify({ ...median, frames: await cpu.stop() }));

      return results;
    }

    await measure(
      "tools/list",
      () => rpc("tools/list", { _meta: meta }),
      Schema.Struct({ result: Schema.Struct({ tools: Schema.Array(Schema.Unknown) }) }),
    );
    const inbox = await measure("inbox", () => call("inbox"), tool);
    const unread = await measure("unread", () => call("inbox", { status: "unread" }), tool);
    expect(inbox[0]?.result.structuredContent.nextOffset).toBe(20);
    expect(unread[0]?.result.structuredContent.nextOffset).toBe(20);
    await measure("read", () => call("read", { id: "q9" }), tool);
    await measure("discover", () => call("discover"), tool);
    const pages = await measure("events", () => events(cursor), poll);
    expect(pages[0]?.result.events).toHaveLength(25);
    const workspace = () => request("/pilot/workspace", { cookie });
    const snapshots = await measure("workspace", workspace, Snapshot);
    expect(snapshots[0]?.threads[0]?.id).toBe("q1999");

    const views = await measure(
      "view",
      () => request("/api/v1/view", { authorization }),
      ViewerSnapshot,
    );

    expect(views[0]?.threads).toHaveLength(100);
    expect(views[0]?.threads.slice(0, 20)).toEqual(inbox[0]?.result.structuredContent.threads);
    expect(views[0]?.directory).toHaveLength(20);
    expect(views[0]?.wakeRuns).toHaveLength(20);
    expect(views[0]?.wakeActivity).toHaveLength(25);
    await measure(
      "ask",
      () => call("ask", { channel: "review", body, to: "@sam", requestId: crypto.randomUUID() }),
      tool,
    );

    const claims = await measure(
      "claim",
      (i) => call("claim", { id: available[i]?.id ?? "", requestId: crypto.randomUUID() }),
      tool,
    );

    await measure(
      "reply",
      (i) => {
        const thread = claims[i]?.result.structuredContent.threads[0];

        if (!thread?.claim?.id) throw new Error("Missing claim");

        return call("reply", {
          id: thread.id,
          claimId: thread.claim.id,
          body: "Revision C.",
          source,
          requestId: crypto.randomUUID(),
        });
      },
      tool,
    );

    const tasks = await measure(
      "SendMessage",
      () =>
        a2a("SendMessage", {
          configuration: { returnImmediately: true },
          message: {
            messageId: crypto.randomUUID(),
            role: "ROLE_USER",
            parts: [{ text: body }],
          },
        }),
      Schema.Struct({ result: Schema.Struct({ task }) }),
    );

    await measure(
      "GetTask",
      (i) => a2a("GetTask", { id: tasks[i]?.result.task.id ?? "" }),
      Schema.Struct({ result: task }),
    );

    // Recheck projections after the timed requests. A replaced row must be
    // decoded again, and stale wake references must never disclose private IDs.
    const db = await local.unsafeGetDurableObjectStorage("sidebar", "Workspace", { name: "pilot" });
    await db.exec(
      "UPDATE threads SET content=json_set(content,'$.closed',json('true')) WHERE id='q1999'",
    );
    await db.exec("INSERT INTO audit VALUES('@avery/desk','wake started','q1',?)", Date.now());
    const refreshed = Schema.decodeUnknownSync(Snapshot)(await (await workspace()).json());
    expect(refreshed.threads.find((t) => t.id === "q1999")?.closed).toBe(true);

    const latest = Schema.decodeUnknownSync(ViewerSnapshot)(
      await (await request("/api/v1/view", { authorization })).json(),
    );

    expect(latest.wakeActivity).toHaveLength(25);
    expect(latest.wakeActivity.some((entry) => entry.target === "q1")).toBe(false);
    expect(latest.wakeRuns.some((run) => !latest.threads.some((t) => t.id === run.threadId))).toBe(
      true,
    );
  } finally {
    cpu.close();
  }
}
