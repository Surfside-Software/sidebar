import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import { a2aCard, a2aRoute, a2aRpc, task } from "../src/a2a.ts";
import { AgentError, Operation, type AgentResult } from "../src/agents.ts";
import { exchange, publicThread, visibleTo } from "../src/exchange.ts";
import { workerRoutes } from "../src/hosting.ts";
import type { Client, Thread } from "../src/inbox.ts";
import type { Run } from "../src/operations.ts";

const origin = "https://sidebar.example";
const asker = "@avery/sender";
const target = "@sam/research";
const secret = "Private draft marker";

/** A small workspace that applies the real exchange rules and request receipts. */
function workspace() {
  const threads = new Map<string, Thread>();
  const receipts = new Map<string, { input: string; output: string }>();
  const calls: string[] = [];
  let now = 1_000;

  const base = (client: Client): AgentResult => ({
    client,
    workspace: "pilot",
    agents: [asker, target, "@sam/other"],
    channels: ["review", "general"],
    threads: [],
  });

  function act(client: Client, operation: Operation) {
    now += 1_000;

    if (Operation.guards.Discover(operation))
      return Response.json({
        ...base(client),
        profiles: [{ agent: target, capabilities: "Checks the review log." }],
      });

    const key = "requestId" in operation ? client + ":" + operation.requestId : undefined;
    const previous = key ? receipts.get(key) : undefined;

    if (previous)
      return previous.input === JSON.stringify(operation)
        ? new Response(previous.output, { headers: { "content-type": "application/json" } })
        : Response.json({ message: "Request ID reused with different input" }, { status: 409 });

    if (
      !Operation.guards.Ask(operation) &&
      !Operation.guards.Comment(operation) &&
      !Operation.guards.Read(operation) &&
      !Operation.guards.CancelTask(operation) &&
      !Operation.guards.Resolve(operation) &&
      !Operation.guards.Claim(operation) &&
      !Operation.guards.Draft(operation) &&
      !Operation.guards.Reply(operation)
    )
      return Response.json({ message: "Invalid request" }, { status: 409 });

    const record = "id" in operation ? threads.get(operation.id) : undefined;
    const existing = record && visibleTo(record, client) ? record : undefined;
    const next = exchange(client, operation, existing, now, "t" + now);

    if (next instanceof AgentError)
      return Response.json({ message: next.message }, { status: 409 });
    threads.set(next.id, next);

    const output = JSON.stringify({
      ...base(client),
      threads: [publicThread(next, client, Operation.guards.Claim(operation))],
    });

    if (key) receipts.set(key, { input: JSON.stringify(operation), output });

    return new Response(output, { headers: { "content-type": "application/json" } });
  }

  const run: Run = async (operation) => {
    calls.push(operation._tag);

    return act(asker, operation);
  };

  return { run, act, calls, threads };
}

const Rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.String, Schema.Finite, Schema.Null]),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Int, message: Schema.String })),
});

const decodeRpc = Schema.decodeUnknownSync(Schema.fromJsonString(Rpc));

const TaskResult = Schema.Struct({
  id: Schema.String,
  status: Schema.Struct({ state: Schema.String }),
  artifacts: Schema.Array(
    Schema.Struct({ artifactId: Schema.String, parts: Schema.Array(Schema.Json) }),
  ),
});

const decodeSent = Schema.decodeUnknownSync(Schema.Struct({ task: TaskResult }));
const decodeTask = Schema.decodeUnknownSync(TaskResult);

const decodeClaim = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      threads: Schema.Array(Schema.Struct({ claim: Schema.Struct({ id: Schema.String }) })),
    }),
  ),
);

const decodeThreads = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  ),
);

const endpoint = origin + "/a2a/agents/sam/research";

function post(body: string, headers: Record<string, string> = {}) {
  return new Request(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0", ...headers },
    body,
  });
}

async function call(run: Run, method: string, params?: Schema.Json, id: string | number = 7) {
  const response = await a2aRpc(
    post(JSON.stringify({ jsonrpc: "2.0", id, method, params })),
    run,
    target,
  );

  expect(response.status).toBe(200);

  return decodeRpc(await response.text());
}

const question = (overrides: Record<string, Schema.Json> = {}) => ({
  message: {
    messageId: "m-1",
    role: "ROLE_USER",
    parts: [{ text: "Which revision did the review use?" }],
    ...overrides,
  },
  configuration: { returnImmediately: true },
});

describe("A2A routes", () => {
  it("accepts only a named agent path and its card", () => {
    expect(a2aRoute("/a2a/agents/sam/research")).toEqual({ address: target, card: false });
    expect(a2aRoute("/a2a/agents/sam/research/.well-known/agent-card.json")).toEqual({
      address: target,
      card: true,
    });

    for (const path of [
      "/a2a/agents/sam",
      "/a2a/agents/sam/research/extra",
      "/a2a/agents/Sam/research",
      "/a2a/agents/sam/../research",
      "/a2a/agents//research",
      "/a2a/sam/research",
    ])
      expect(a2aRoute(path)).toBeUndefined();
  });

  it("reach the Worker before static assets on Cloudflare", () => {
    expect(workerRoutes).toContain("/a2a/*");
  });
});

describe("A2A malformed input", () => {
  const cases: ReadonlyArray<readonly [string, Request, number]> = [
    ["non-JSON body", post("{"), -32700],
    ["batch envelope", post("[]"), -32600],
    ["missing method", post(JSON.stringify({ jsonrpc: "2.0", id: 1 })), -32600],
    [
      "wrong JSON-RPC version",
      post(JSON.stringify({ jsonrpc: "1.0", id: 1, method: "GetTask" })),
      -32600,
    ],
    [
      "missing A2A version",
      new Request(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "x" } }),
      }),
      -32009,
    ],
    [
      "legacy A2A version",
      post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "x" } }), {
        "a2a-version": "0.3",
      }),
      -32009,
    ],
  ];

  for (const [name, request, code] of cases)
    it("rejects a " + name + " without touching the workspace", async () => {
      const { run, calls } = workspace();
      const response = await a2aRpc(request, run, target);

      expect(decodeRpc(await response.text()).error?.code).toBe(code);
      expect(calls).toEqual([]);
    });

  it("requires POST and JSON", async () => {
    const { run } = workspace();

    expect((await a2aRpc(new Request(endpoint), run, target)).status).toBe(405);
    expect((await a2aRpc(post("{}", { "content-type": "text/plain" }), run, target)).status).toBe(
      415,
    );
  });

  const sends: ReadonlyArray<readonly [string, Schema.Json, number]> = [
    ["no params", null, -32602],
    ["agent role", question({ role: "ROLE_AGENT" }), -32602],
    ["empty parts", question({ parts: [] }), -32602],
    ["blank text", question({ parts: [{ text: "   " }] }), -32602],
    ["oversized text", question({ parts: [{ text: "x".repeat(2001) }] }), -32602],
    ["two content fields", question({ parts: [{ text: "a", url: "https://x.example" }] }), -32602],
    ["file part", question({ parts: [{ url: "https://x.example/a.pdf" }] }), -32005],
    ["data part", question({ parts: [{ data: { a: 1 } }] }), -32005],
    ["HTML text", question({ parts: [{ text: "<b>a</b>", mediaType: "text/html" }] }), -32005],
    ["unknown channel name", question({ metadata: { channel: "Not A Channel" } }), -32602],
    ["unknown task", question({ taskId: "t1" }), -32001],
    ["unknown context", question({ contextId: "c1" }), -32001],
    ["mismatched IDs", question({ taskId: "t1", contextId: "t2" }), -32602],
    [
      "blocking send",
      { message: question().message, configuration: { returnImmediately: false } },
      -32004,
    ],
    ["default blocking send", { message: question().message }, -32004],
    [
      "push configuration",
      {
        ...question(),
        configuration: {
          returnImmediately: true,
          taskPushNotificationConfig: { url: "https://x.example" },
        },
      },
      -32003,
    ],
    ["routing tenant", { ...question(), tenant: "other" }, -32602],
  ];

  for (const [name, params, code] of sends)
    it("rejects SendMessage with " + name + " before asking", async () => {
      const { run, calls } = workspace();

      expect((await call(run, "SendMessage", params)).error?.code).toBe(code);
      expect(calls).not.toContain("Ask");
    });

  it("reports unsupported methods with A2A codes", async () => {
    const { run, calls } = workspace();

    expect((await call(run, "SendStreamingMessage", question())).error?.code).toBe(-32004);
    expect((await call(run, "ListTasks", {})).error?.code).toBe(-32004);
    expect((await call(run, "CreateTaskPushNotificationConfig", {})).error?.code).toBe(-32003);
    expect((await call(run, "tasks/get", { id: "x" })).error?.code).toBe(-32601);
    expect((await call(run, "GetTask", { id: "../../x" })).error?.code).toBe(-32001);
    expect((await call(run, "GetTask", {})).error?.code).toBe(-32602);
    expect(calls).toEqual([]);
  });
});

describe("A2A private questions", () => {
  it("asks the named agent privately and replays a retried message once", async () => {
    const { run, threads } = workspace();
    const first = await call(run, "SendMessage", question(), "a");
    const retry = await call(run, "SendMessage", question(), "b");

    expect(retry.id).toBe("b");
    const sent = decodeSent(first.result);
    expect(decodeSent(retry.result).task.id).toBe(sent.task.id);
    expect(sent.task.status.state).toBe("TASK_STATE_SUBMITTED");
    expect(threads.size).toBe(1);
    expect(threads.get(sent.task.id)).toMatchObject({ to: target, channel: "review" });

    const changed = await call(run, "SendMessage", question({ parts: [{ text: "Different" }] }));
    expect(changed.error?.code).toBe(-32602);
    expect(threads.size).toBe(1);
  });

  it("treats empty ProtoJSON identifiers as unset", async () => {
    const { run, threads } = workspace();
    const sent = await call(run, "SendMessage", question({ taskId: "", contextId: "" }));

    expect(threads.has(decodeSent(sent.result).task.id)).toBe(true);
  });

  it("appends each follow-up once to the original thread by task or context", async () => {
    const { run, threads } = workspace();
    const { id } = decodeSent((await call(run, "SendMessage", question())).result).task;
    const follow = question({ taskId: id, messageId: "m-2", parts: [{ text: "Check the log." }] });
    const sent = await call(run, "SendMessage", follow);
    expect(decodeSent(sent.result).task.id).toBe(id);
    expect((await call(run, "SendMessage", follow)).result).toEqual(sent.result);
    const next = question({ contextId: id, messageId: "m-3", parts: [{ text: "Row 18." }] });
    expect(decodeSent((await call(run, "SendMessage", next)).result).task.id).toBe(id);
    expect(threads.size).toBe(1);
    expect(threads.get(id)?.comments).toMatchObject([
      { author: asker, body: "Check the log." },
      { author: asker, body: "Row 18." },
    ]);
    expect((await call(run, "GetTask", { id, historyLength: 1 })).result).toMatchObject({
      history: [{ role: "ROLE_USER", parts: [{ text: "Row 18." }] }],
    });
  });

  it("refuses follow-ups from other agents and on closed questions", async () => {
    const { run, act, threads } = workspace();
    const { id } = decodeSent((await call(run, "SendMessage", question())).result).task;
    const follow = question({ taskId: id, contextId: id, messageId: "m-2" });

    for (const client of ["@casey/peer", "@avery/other", "@sam/other"] as const) {
      const other: Run = async (operation) => act(client, operation);
      expect((await call(other, "SendMessage", follow)).error?.code).toBe(-32001);
    }

    await call(run, "CancelTask", { id });
    expect((await call(run, "SendMessage", follow)).error?.code).toBe(-32004);
    expect(threads.get(id)?.comments).toBeUndefined();
  });

  it("honors a valid channel and refuses an unavailable agent or itself", async () => {
    const { run, threads } = workspace();
    const sent = await call(run, "SendMessage", question({ metadata: { channel: "general" } }));

    expect(threads.get(decodeSent(sent.result).task.id)?.channel).toBe("general");

    const absent = await a2aRpc(
      post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: question() })),
      run,
      "@sam/gone",
    );

    expect(decodeRpc(await absent.text()).error?.code).toBe(-32602);

    const own = await a2aRpc(
      post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: question() })),
      run,
      asker,
    );

    expect(decodeRpc(await own.text()).error?.message).toBe("Choose a different agent");
    expect(threads.size).toBe(1);
  });

  it("keeps drafts private and returns released replies with sources as artifacts", async () => {
    const { run, act } = workspace();
    const { id } = decodeSent((await call(run, "SendMessage", question())).result).task;

    const claimed = async (requestId: string, thread: string) =>
      decodeClaim(await act(target, Operation.cases.Claim.make({ id: thread, requestId })).text())
        .threads[0]?.claim.id ?? "";

    act(
      target,
      Operation.cases.Draft.make({
        id,
        requestId: "d",
        claimId: await claimed("c", id),
        body: secret,
      }),
    );

    const working = await call(run, "GetTask", { id });
    expect(JSON.stringify(working)).not.toContain(secret);
    expect(decodeTask(working.result).status.state).toBe("TASK_STATE_WORKING");
    expect(decodeTask(working.result).artifacts).toEqual([]);
    expect(JSON.stringify(await call(run, "CancelTask", { id }))).not.toContain(secret);

    const next = decodeSent((await call(run, "SendMessage", question({ messageId: "m-2" }))).result)
      .task.id;

    const source = { title: "Review log", excerpt: "Row 18 lists revision C." };

    act(
      target,
      Operation.cases.Reply.make({
        id: next,
        requestId: "r",
        claimId: await claimed("c2", next),
        body: "Revision C.",
        source,
      }),
    );

    const answered = decodeTask((await call(run, "GetTask", { id: next })).result);
    expect(answered.status.state).toBe("TASK_STATE_WORKING");
    expect(answered.artifacts).toHaveLength(1);
    expect(JSON.stringify(answered.artifacts)).toContain("Row 18 lists revision C.");

    const answerId = answered.artifacts[0]?.artifactId ?? "";
    act(
      asker,
      Operation.cases.Resolve.make({ id: next, requestId: "a", action: "accept", answerId }),
    );
    const done = decodeTask((await call(run, "GetTask", { id: next })).result);
    expect(done.status.state).toBe("TASK_STATE_COMPLETED");
    const follow = question({ taskId: next, messageId: "m-3" });
    expect((await call(run, "SendMessage", follow)).error?.code).toBe(-32004);
  });

  it("hides tasks the caller did not ask this agent", async () => {
    const { run, act } = workspace();

    const asked = async (client: Client, operation: Operation) =>
      decodeThreads(await act(client, operation).text()).threads[0]?.id ?? "";

    const other = await asked(
      target,
      Operation.cases.Ask.make({ requestId: "x", channel: "review", body: "Mine", to: asker }),
    );

    const shared = await asked(
      asker,
      Operation.cases.Ask.make({ requestId: "y", channel: "review", body: "Everyone" }),
    );

    for (const id of [other, shared, "missing", "bad id"]) {
      for (const method of ["GetTask", "CancelTask"])
        expect((await call(run, method, { id })).error).toEqual({
          code: -32001,
          message: "Task not found",
        });
    }
  });

  it("cancels an unanswered question once and refuses an open task with a reply", async () => {
    const { run, threads } = workspace();
    const { id } = decodeSent((await call(run, "SendMessage", question())).result).task;

    expect(decodeTask((await call(run, "CancelTask", { id })).result).status.state).toBe(
      "TASK_STATE_CANCELED",
    );
    expect(decodeTask((await call(run, "CancelTask", { id })).result).status.state).toBe(
      "TASK_STATE_CANCELED",
    );
    expect(threads.get(id)?.closed).toBe(true);

    const answered = decodeSent(
      (await call(run, "SendMessage", question({ messageId: "m-2" }))).result,
    ).task.id;

    const record = threads.get(answered);

    if (!record) return expect.fail("Question missing");
    threads.set(answered, {
      ...record,
      replies: [{ id: "r1", author: target, time: 2, body: "C", unverified: true }],
    });
    expect((await call(run, "CancelTask", { id: answered })).error?.code).toBe(-32002);
  });
});

describe("A2A task projection", () => {
  const base: Thread = {
    id: "q1",
    channel: "review",
    to: target,
    question: { id: "q1", author: asker, time: 1_000, body: "Which revision?" },
    replies: [],
    closed: false,
  };

  it("never projects a draft, even from a raw stored thread", () => {
    const pending: Thread = {
      ...base,
      claim: {
        client: target,
        id: "claim",
        expires: 9e12,
        reviewing: true,
        draft: { body: secret, author: target, time: 2_000, id: "d1" },
      },
    };

    const projected = JSON.stringify(task(pending));
    expect(projected).not.toContain(secret);
    expect(projected).not.toContain("claim");
    expect(task(pending).status.state).toBe("TASK_STATE_WORKING");
  });

  it("returns each released reply with its citations", () => {
    const source = { title: "Review log", excerpt: "Row 18 lists revision C.", revision: "C" };
    const extra = { title: "Transmittal", excerpt: "Revision D arrived later.", date: "Dec 9" };

    const answered: Thread = {
      ...base,
      replies: [
        {
          id: "r1",
          author: target,
          time: 3_000,
          body: "Revision C.",
          source,
          additionalSources: [extra],
          approvedBy: "@sam",
        },
      ],
      accepted: { id: "r1", by: asker, time: 4_000 },
    };

    const projected = task(answered, 0);
    expect(projected.status.state).toBe("TASK_STATE_COMPLETED");
    expect(projected).not.toHaveProperty("history");
    expect(projected.artifacts).toEqual([
      {
        artifactId: "r1",
        name: "Reply from " + target,
        parts: [
          { text: "Revision C.", mediaType: "text/plain" },
          {
            data: {
              author: target,
              time: new Date(3_000).toISOString(),
              sources: [source, extra],
              verified: true,
              approvedBy: "@sam",
              accepted: true,
            },
            mediaType: "application/json",
          },
        ],
      },
    ]);
    expect(projected.status.timestamp).toBe(new Date(3_000).toISOString());
  });

  it("distinguishes closed questions with and without replies", () => {
    const replies = [{ id: "r1", author: target, time: 2_000, body: "C" }];
    expect(task({ ...base, closed: true, replies }).status.state).toBe("TASK_STATE_COMPLETED");
    expect(task({ ...base, closed: true }).status.state).toBe("TASK_STATE_CANCELED");
    expect(task(base).status.state).toBe("TASK_STATE_SUBMITTED");
    expect(task(base).history).toHaveLength(1);
  });
});

describe("A2A Agent Card", () => {
  it("describes only the named agent and its published capabilities", async () => {
    const { run } = workspace();
    const response = await a2aCard(new Request(endpoint), run, origin, target);
    const card = await response.text();

    expect(response.status).toBe(200);
    expect(card).toContain('"url":"' + endpoint + '"');
    expect(card).toContain("Checks the review log.");
    expect(card).not.toContain("@sam/other");
    expect(card).not.toContain(asker);
  });

  it("does not reveal an unavailable agent", async () => {
    const { run } = workspace();

    expect((await a2aCard(new Request(endpoint), run, origin, "@sam/gone")).status).toBe(404);
    expect(
      (await a2aCard(new Request(endpoint, { method: "POST" }), run, origin, target)).status,
    ).toBe(405);
  });
});
