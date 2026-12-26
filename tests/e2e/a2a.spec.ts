import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { Response as LocalResponse } from "miniflare";
import { Message, TaskState, type Task } from "@a2a-js/sdk";
import {
  ClientFactory,
  ClientFactoryOptions,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
} from "@a2a-js/sdk/client";
import { readGrant } from "../../scripts/grant.ts";
import { startRuntime } from "../../scripts/runtime.ts";
import { a2aRpc } from "../../src/a2a.ts";
import { AgentResult, Operation } from "../../src/agents.ts";
import type { MemberRequest } from "../../src/member-request.ts";
import { installation, type Actor } from "./installation.ts";

const secret = "Unreleased draft marker";

/** The official client with Sidebar's OAuth grant for one named agent. */
function sdk(actor: Actor) {
  const fetchImpl: typeof fetch = async (input, init) => {
    const grant = await readGrant(actor.file);
    const headers = new Headers(init?.headers);
    headers.set("authorization", "Bearer " + grant.tokens.access_token);

    return fetch(input, { ...init, headers, redirect: "error" });
  };

  return new ClientFactory(
    ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
      transports: [new JsonRpcTransportFactory({ fetchImpl })],
      cardResolver: new DefaultAgentCardResolver({ fetchImpl }),
      clientConfig: { polling: true },
    }),
  );
}

/** SendMessage returns a Task or a direct Message. Sidebar always returns a Task. */
function asTask(result: Task | Message) {
  if (!("status" in result)) throw new Error("Expected a task");

  return result;
}

const ask = (messageId: string, text: string, taskId?: string) => ({
  tenant: "",
  message: Message.fromJSON({ messageId, taskId, role: "ROLE_USER", parts: [{ text }] }),
  configuration: undefined,
  metadata: undefined,
});

test("official A2A SDK follows a private question through acceptance", async ({ browser }) => {
  test.setTimeout(120000);
  const pilot = await installation(browser);

  try {
    const avery = await pilot.pair("avery", "sender");
    await avery.invite("sam");
    await avery.invite("casey");
    const sam = await pilot.pair("sam", "research");
    const casey = await pilot.pair("casey", "peer");
    const endpoint = pilot.origin + "/a2a/agents/sam/research";

    const anonymous = await fetch(endpoint + "/.well-known/agent-card.json");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toContain("resource_metadata=");
    expect(
      (
        await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", "a2a-version": "1.0" },
          body: "{}",
        })
      ).status,
    ).toBe(401);

    const client = await sdk(avery).createFromUrl(endpoint + "/");
    const card = await client.getAgentCard();
    expect(card.name).toBe("@sam/research");
    expect(card.supportedInterfaces[0]?.url).toBe(endpoint);
    expect(card.skills.map((skill) => skill.id)).toEqual(["private-question"]);
    expect(JSON.stringify(card)).not.toContain("@casey");

    await expect(
      sdk(avery).createFromUrl(pilot.origin + "/a2a/agents/sam/missing/"),
    ).rejects.toThrow(/404/);

    const messageId = crypto.randomUUID();

    const first = asTask(
      await client.sendMessage(ask(messageId, "Which revision did the review use?")),
    );

    const retry = asTask(
      await client.sendMessage(ask(messageId, "Which revision did the review use?")),
    );

    expect(retry.id).toBe(first.id);
    expect(first.status?.state).toBe(TaskState.TASK_STATE_SUBMITTED);

    const inbox = await sam.call("inbox", {});
    expect(inbox.threads.filter((thread) => thread.id === first.id)).toHaveLength(1);
    expect(inbox.threads.find((thread) => thread.id === first.id)).toMatchObject({
      to: "@sam/research",
    });

    // Casey shares the workspace but cannot see or retrieve a private question.
    expect((await casey.call("search", { text: "revision" })).matches).toEqual([]);
    const stranger = await sdk(casey).createFromUrl(endpoint + "/");
    await expect(stranger.getTask({ tenant: "", id: first.id })).rejects.toThrow(/Task not found/);

    const claimed = await sam.call("claim", { id: first.id, requestId: crypto.randomUUID() });
    const claimId = claimed.threads[0]?.claim?.id ?? "";

    const drafted = await sam.call("draft", {
      id: first.id,
      requestId: crypto.randomUUID(),
      claimId,
      body: secret,
      source: { title: "Review log", excerpt: "Row 18 lists revision C.", revision: "C" },
    });

    const working = await client.getTask({ tenant: "", id: first.id });
    expect(working.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(working.artifacts).toEqual([]);
    expect(JSON.stringify(working)).not.toContain(secret);

    const draftId = drafted.threads[0]?.claim?.draft?.id ?? "";
    await sam.manage({ id: first.id, decision: "approve", draftId });

    // A lookup at a different endpoint must not acknowledge the answer.
    const desk = await pilot.pair("avery", "desk", avery.page);
    const personal = await sdk(avery).createFromUrl(pilot.origin + "/a2a/agents/avery/desk/");
    await expect(personal.getTask({ tenant: "", id: first.id })).rejects.toThrow(/Task not found/);
    await expect(
      personal.cancelTask({ tenant: "", id: first.id, metadata: undefined }),
    ).rejects.toThrow(/Task not found/);
    const sibling = await sdk(desk).createFromUrl(endpoint + "/");
    await expect(
      sibling.cancelTask({ tenant: "", id: first.id, metadata: undefined }),
    ).rejects.toThrow(/Task not found/);
    const unread = await avery.call("inbox", { status: "unread" });
    expect(unread.threads.map((row) => row.id)).toContain(first.id);

    const own = asTask(await personal.sendMessage(ask(crypto.randomUUID(), "What changed?")));
    const pending = await desk.call("inbox", { status: "unread" });
    expect(pending.threads.map((row) => row.id)).toContain(own.id);

    const answered = await client.getTask({ tenant: "", id: first.id });
    expect(answered.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(answered.artifacts).toHaveLength(1);
    const [text, data] = answered.artifacts[0]?.parts ?? [];
    expect(text?.content).toEqual({ $case: "text", value: secret });
    expect(data?.content).toMatchObject({
      $case: "data",
      value: {
        author: "@sam/research",
        approvedBy: "@sam",
        verified: true,
        sources: [{ title: "Review log", excerpt: "Row 18 lists revision C.", revision: "C" }],
      },
    });

    await expect(
      client.cancelTask({ tenant: "", id: first.id, metadata: undefined }),
    ).rejects.toThrow(/released reply/);

    const follow = ask(crypto.randomUUID(), "I found the log.", first.id);
    await expect(stranger.sendMessage(follow)).rejects.toThrow(/Task not found/);
    const continued = asTask(await client.sendMessage(follow));
    expect(continued.id).toBe(first.id);
    expect(continued.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(continued.history.at(-1)?.parts[0]?.content).toEqual({
      $case: "text",
      value: "I found the log.",
    });
    const read = await sam.call("read", { id: first.id });
    expect(read.threads[0]?.comments).toMatchObject([
      { author: "@avery/sender", body: "I found the log." },
    ]);

    const answerId = answered.artifacts[0]?.artifactId ?? "";
    await avery.call("resolve", {
      id: first.id,
      action: "clarify",
      answerId,
      question: "Was it row 18 or 19?",
      requestId: crypto.randomUUID(),
    });
    const clarifying = await client.getTask({ tenant: "", id: first.id });
    expect(clarifying.status?.state).toBe(TaskState.TASK_STATE_WORKING);

    await sam.call("correct", {
      id: first.id,
      answerId,
      body: "Revision C is in row 19.",
      requestId: crypto.randomUUID(),
    });
    const corrected = await client.getTask({ tenant: "", id: first.id });
    expect(corrected.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(corrected.artifacts).toHaveLength(2);
    expect(corrected.artifacts[1]?.parts[1]?.content).toMatchObject({
      value: { corrects: answerId },
    });

    await avery.call("resolve", {
      id: first.id,
      action: "accept",
      answerId: corrected.artifacts[1]?.artifactId ?? "",
      requestId: crypto.randomUUID(),
    });
    const done = await client.getTask({ tenant: "", id: first.id });
    expect(done.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);

    const withdrawn = asTask(
      await client.sendMessage(ask(crypto.randomUUID(), "Never mind this one?")),
    );

    const cancel = () => client.cancelTask({ tenant: "", id: withdrawn.id, metadata: undefined });
    const stored = async () => (await avery.call("read", { id: withdrawn.id })).threads[0];
    const canceled = await cancel();
    expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(await cancel()).toEqual(canceled);
    expect((await stored())?.resolutions).toMatchObject([{ closed: true }]);

    await avery.call("resolve", {
      id: withdrawn.id,
      action: "reopen",
      requestId: crypto.randomUUID(),
    });
    const status = async () => (await client.getTask({ tenant: "", id: withdrawn.id })).status;
    expect((await status())?.state).toBe(TaskState.TASK_STATE_SUBMITTED);
    const [again, retryCancel] = await Promise.all([cancel(), cancel()]);
    expect(again.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(retryCancel).toEqual(again);
    expect(await status()).toEqual(again.status);
    expect(await stored()).toMatchObject({
      closed: true,
      resolutions: [{ closed: true }, { closed: false }, { closed: true }],
    });

    // The default SDK mode blocks until completion, which a person-backed answer cannot honor.
    const blocking = await new ClientFactory(
      ClientFactoryOptions.createFrom(sdk(avery).options, { clientConfig: { polling: false } }),
    ).createFromUrl(endpoint + "/");

    await expect(blocking.sendMessage(ask(crypto.randomUUID(), "Will this wait?"))).rejects.toThrow(
      /returnImmediately/,
    );

    await avery.manage({ client: "@avery/sender", enabled: false });
    await expect(client.getTask({ tenant: "", id: first.id })).rejects.toThrow();
  } finally {
    await pilot.close();
  }
});

test("a reply committed just before cancellation stays open and unread", async () => {
  const origin = "http://127.0.0.1:4173";

  const { local } = await startRuntime({
    stage: "development",
    origin,
    owner: "avery@sidebar.test",
    handle: "avery",
    secret: crypto.randomUUID(),
    keys: "{}",
    mailbox: { type: "fetcher", handler: () => new LocalResponse(null, { status: 403 }) },
  });

  try {
    const spaces = await local.getDurableObjectNamespace("WORKSPACES", "sidebar");
    const workspace = spaces.getByName("pilot");

    const member = async (input: MemberRequest) => {
      const context = {
        space: "pilot",
        address: input.owner,
        admin: input.owner === "@avery",
        people: ["@avery", "@sam"],
        channels: ["review"],
        origin,
      };

      const response = await workspace.fetch("https://workspace.invalid/internal/member", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ context, input }),
      });

      return new Response(await response.text(), { status: response.status });
    };

    const asker = { owner: "@avery", clientId: "sender" };
    const responder = { owner: "@sam", clientId: "research" };
    const recipient = "@sam/research";
    expect((await member({ ...asker, kind: "grant", address: "@avery/sender" })).ok).toBe(true);
    expect((await member({ ...responder, kind: "grant", address: recipient })).ok).toBe(true);
    const decode = Schema.decodeUnknownSync(Schema.fromJsonString(AgentResult));

    const act = async (actor: typeof asker, operation: Operation) =>
      decode(await (await member({ ...actor, kind: "agent", operation })).text()).threads[0];

    const asked = await act(
      asker,
      Operation.cases.Ask.make({
        requestId: "ask",
        channel: "review",
        body: "Which revision?",
        to: recipient,
      }),
    );

    const id = asked?.id ?? "";
    const slot = await act(responder, Operation.cases.Claim.make({ id, requestId: "claim" }));

    const request = new Request(origin + "/a2a/agents/sam/research", {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "CancelTask", params: { id } }),
    });

    // Let any preflight read finish, then commit the reply before the write reaches SQLite.
    const response = await a2aRpc(
      request,
      async (operation) => {
        if (!Operation.guards.Read(operation))
          await act(
            responder,
            Operation.cases.Reply.make({
              id,
              claimId: slot?.claim?.id ?? "",
              requestId: "reply",
              body: "Revision C.",
            }),
          );

        return member({ ...asker, kind: "agent", operation });
      },
      recipient,
    );

    expect(await response.json()).toMatchObject({ error: { code: -32002 } });
    expect(await act(asker, Operation.cases.Inbox.make({ status: "unread" }))).toMatchObject({
      id,
      closed: false,
      replies: [{ body: "Revision C." }],
    });
    const close = Operation.cases.Resolve.make({ id, action: "close", requestId: "close" });
    const closed = await act(asker, close);
    expect(closed?.closed).toBe(true);
    await act(asker, Operation.cases.Resolve.make({ id, action: "reopen", requestId: "reopen" }));
    expect(await act(asker, close)).toEqual(closed);
    expect((await act(asker, Operation.cases.Read.make({ id })))?.closed).toBe(false);
  } finally {
    await local.dispose();
  }
});
