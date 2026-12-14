import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";
import type { WebsiteEnv } from "../alchemy.run.ts";
import {
  AgentError,
  Connection,
  LocalKeys,
  Operation,
  SetAccess,
  type AgentResult,
  type Notice,
  type Reason,
} from "./agents.ts";
import {
  activity,
  currentThread,
  exchange,
  noticeFor,
  releaseClaim,
  forAgent,
  person,
  visibleTo,
} from "./exchange.ts";
import { channels, clients, Change, Address, Thread, type Client } from "./inbox.ts";
import { pilot } from "./pilot.ts";
import { isSample, sampleThreads } from "./sample.ts";

const MemberRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("grant"),
    owner: Address,
    clientId: Schema.String,
    address: Address,
  }),
  Schema.Struct({
    kind: Schema.Literal("browser"),
    owner: Address,
    revoke: Schema.optionalKey(Address),
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    owner: Address,
    clientId: Schema.String,
    operation: Operation,
  }),
]);

export type MemberRequest = typeof MemberRequest.Type;

const parseMember = Schema.decodeUnknownOption(Schema.fromJsonString(MemberRequest));

const decodeThread = Schema.decodeUnknownSync(Schema.fromJsonString(Thread));
const parseChange = Schema.decodeUnknownOption(Schema.fromJsonString(Change));

const parseOperation = Schema.decodeUnknownOption(Schema.fromJsonString(Operation), {
  onExcessProperty: "error",
});

const parseAccess = Schema.decodeUnknownOption(Schema.fromJsonString(SetAccess));
const parseKeys = Schema.decodeUnknownOption(Schema.fromJsonString(LocalKeys));
const decodeConnection = Schema.decodeUnknownSync(Connection);

const decodeProgress = Schema.decodeUnknownSync(
  Schema.Struct({
    seen: Schema.Int,
    offered: Schema.Int,
    retryAt: Schema.Int,
    attempts: Schema.Int,
  }),
);

const denied = (message: typeof Reason.Type, status = 409) =>
  Response.json({ message }, { status });

/** Only the successful claim call and its identical retry receive the claim ID. */
function publicThread(thread: Thread): Thread {
  const { claim, claims, ...rest } = thread;

  const visible = claims
    ? { ...rest, claims: claims.map(({ client, expires }) => ({ client, expires })) }
    : rest;

  return claim ? { ...visible, claim: { client: claim.client, expires: claim.expires } } : visible;
}

/** Separate SQLite stores for the local demo and the authenticated pilot. */
export class Workspace extends DurableObject {
  private readonly sql = this.ctx.storage.sql;
  private readonly keys: Option.Option<typeof LocalKeys.Type>;

  constructor(ctx: DurableObjectState, env: WebsiteEnv) {
    super(ctx, env);
    this.keys = parseKeys("LOCAL_AGENT_KEYS" in env ? env.LOCAL_AGENT_KEYS : undefined);
    ctx.storage.transactionSync(() => {
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, content TEXT NOT NULL)",
      );
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS connections (client TEXT PRIMARY KEY, lastSeen INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1)",
      );
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS receipts (client TEXT, requestId TEXT, operation TEXT, response TEXT, PRIMARY KEY (client,requestId))",
      );
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS progress (
           owner TEXT, thread TEXT, seen INTEGER DEFAULT -1, offered INTEGER DEFAULT -1,
           agent TEXT, retryAt INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0,
           PRIMARY KEY (owner, thread)
         )`,
      );

      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS grants (owner TEXT, clientId TEXT, address TEXT UNIQUE, PRIMARY KEY (owner,clientId))",
      );

      if (
        ctx.id.name !== "pilot" &&
        this.sql.exec("SELECT id FROM threads LIMIT 1").toArray().length === 0
      ) {
        for (const thread of sampleThreads(Date.now()).toReversed()) this.save(thread);
      }
    });
  }

  private save(thread: Thread) {
    this.sql.exec(
      "INSERT OR REPLACE INTO threads VALUES (?, ?)",
      thread.id,
      JSON.stringify(thread),
    );

    return Response.json(publicThread(thread));
  }

  private records() {
    return this.sql
      .exec("SELECT content FROM threads ORDER BY rowid DESC")
      .toArray()
      .map((row) => decodeThread(row.content));
  }

  private threads(now: number) {
    return this.records().map((thread) => publicThread(currentThread(thread, now)));
  }

  private thread(id: string) {
    const [row] = this.sql.exec("SELECT content FROM threads WHERE id = ?", id).toArray();

    return row && decodeThread(row.content);
  }

  private connections() {
    return this.sql
      .exec("SELECT client,lastSeen,enabled FROM connections ORDER BY lastSeen DESC")
      .toArray()
      .map((row) => decodeConnection({ ...row, enabled: row.enabled === 1 }));
  }

  private progress(client: Client, id: string) {
    const [row] = this.sql
      .exec(
        "SELECT seen,offered,retryAt,attempts FROM progress WHERE owner=? AND thread=?",
        person(client),
        id,
      )
      .toArray();

    return row && decodeProgress(row);
  }

  private revoke(address: Client, now: number) {
    this.sql.exec("UPDATE connections SET enabled=0 WHERE client=?", address);
    this.sql.exec("UPDATE progress SET retryAt=0 WHERE agent=?", address);

    for (const item of this.records()) {
      const thread = forAgent(item, address, now);

      if (thread.claim?.client === address) this.save(releaseClaim(thread, now, "Access revoked."));
    }
  }

  private snapshot() {
    const connections = this.connections();
    const threads = this.threads(Date.now());

    return Response.json({
      connections,
      threads: connections.length ? threads.filter((thread) => !isSample(thread.id)) : threads,
    });
  }

  private member(input: MemberRequest, now: number) {
    const { owner } = input;

    if (input.kind === "browser") {
      if (input.revoke) {
        const address = input.revoke;

        if (person(address) !== owner) return denied("Access denied", 403);
        this.revoke(address, now);
      }

      return Response.json({
        owner,
        connections: this.connections().filter((entry) => person(entry.client) === owner),
        threads: this.records()
          .filter((item) => !isSample(item.id) && visibleTo(item, owner))
          .map((item) => publicThread(forAgent(item, owner, now))),
      });
    }

    const [grant] = this.sql
      .exec("SELECT address FROM grants WHERE owner=? AND clientId=?", owner, input.clientId)
      .toArray();

    if (input.kind === "grant") {
      if (person(input.address) !== owner || (grant && grant.address !== input.address))
        return denied("Access denied", 403);

      if (!grant) {
        if (this.sql.exec("SELECT 1 FROM grants WHERE address=?", input.address).toArray().length)
          return denied("Invalid request");
        this.sql.exec("INSERT INTO grants VALUES (?,?,?)", owner, input.clientId, input.address);
        this.sql.exec("INSERT INTO connections (client,lastSeen) VALUES (?,?)", input.address, now);
      }

      return Response.json({ ok: true });
    }

    if (!grant || !Schema.is(Address)(grant.address)) return denied("Access denied", 403);

    return this.agent(grant.address, input.operation, now);
  }

  private agent(client: Client, op: Operation, now: number) {
    this.sql.exec(
      "INSERT INTO connections (client,lastSeen) VALUES (?,?) ON CONFLICT(client) DO UPDATE SET lastSeen=excluded.lastSeen WHERE enabled=1",
      client,
      now,
    );

    const agents = this.connections()
      .filter((row) => row.enabled)
      .map((row) => row.client);

    if (!agents.includes(client)) return denied("Access denied", 403);

    const result = (threads: ReadonlyArray<Thread>): typeof AgentResult.Type => ({
      client,
      channels,
      agents,
      threads,
    });

    if (Operation.guards.Connect(op)) return Response.json(result([]));

    if (Operation.guards.Notices(op)) {
      // The transaction serializes simultaneous prompt hooks. Serve older work first.
      const notices: Notice[] = [];

      for (const row of this.records().reverse()) {
        if (isSample(row.id) || !visibleTo(row, client)) continue;
        const thread = forAgent(row, client, now);
        const pending = noticeFor(client, thread, now, this.progress(client, row.id));

        if (!pending) continue;

        if (pending.updated !== thread) this.save(pending.updated);
        this.sql.exec(
          `INSERT INTO progress(owner,thread,offered,agent,retryAt,attempts) VALUES (?,?,?,?,?,?)
           ON CONFLICT(owner,thread) DO UPDATE SET offered=excluded.offered,agent=excluded.agent,
           retryAt=excluded.retryAt,attempts=excluded.attempts`,
          person(client),
          row.id,
          pending.offered,
          client,
          pending.retryAt,
          pending.attempts,
        );
        notices.push(pending.notice);

        if (notices.length === 5) break;
      }

      return Response.json(notices);
    }

    if (Operation.guards.Inbox(op)) {
      const rows = this.records().flatMap((thread) =>
        !isSample(thread.id) &&
        visibleTo(thread, client) &&
        (!op.channel || thread.channel === op.channel)
          ? [publicThread(forAgent(thread, client, now))]
          : [],
      );

      return Response.json(result(rows));
    }

    if ("requestId" in op) {
      const [previous] = this.sql
        .exec(
          "SELECT operation,response FROM receipts WHERE client=? AND requestId=?",
          client,
          op.requestId,
        )
        .toArray();

      if (previous)
        return previous.operation === JSON.stringify(op)
          ? new Response(Schema.decodeUnknownSync(Schema.String)(previous.response), {
              headers: { "Content-Type": "application/json" },
            })
          : denied("Request ID reused with different input");
    }

    if (
      Operation.guards.Ask(op) &&
      op.to &&
      !agents.some((agent) => agent === op.to || person(agent) === op.to)
    )
      return denied("Recipient unavailable");
    const record = "id" in op && !isSample(op.id) ? this.thread(op.id) : undefined;

    const existing =
      record && visibleTo(record, client) ? forAgent(record, client, now) : undefined;

    const updated = exchange(client, op, existing, now, crypto.randomUUID());

    if (updated instanceof AgentError) return denied(updated.message);

    if (Operation.guards.Read(op))
      this.sql.exec(
        `INSERT INTO progress(owner,thread,seen) VALUES (?,?,?)
         ON CONFLICT(owner,thread) DO UPDATE SET seen=excluded.seen`,
        person(client),
        updated.id,
        activity(updated),
      );

    if (updated !== existing) this.save(updated);

    const response = result([
      Operation.guards.Claim(op) && updated.claim
        ? { ...publicThread(updated), claim: updated.claim }
        : publicThread(updated),
    ]);

    if ("requestId" in op)
      this.sql.exec(
        "INSERT INTO receipts VALUES (?,?,?,?)",
        client,
        op.requestId,
        JSON.stringify(op),
        JSON.stringify(response),
      );

    return Response.json(response);
  }

  override async fetch(request: Request) {
    const path = new URL(request.url).pathname;

    if (request.method === "GET" && path === "/api/inbox")
      return Response.json(this.threads(Date.now()));

    if (request.method === "GET" && path === "/api/workspace") return this.snapshot();

    if (request.method !== "POST") return new Response(null, { status: 405 });

    if (request.headers.get("Content-Type") !== "application/json")
      return new Response(null, { status: 415 });

    const body = await request.text();
    const time = Date.now();

    if (path === "/internal/member") {
      const input = parseMember(body);

      if (Option.isNone(input)) return denied("Invalid request", 400);

      return this.ctx.storage.transactionSync(() => this.member(input.value, time));
    }

    if (path === "/api/agent") {
      const keys = Option.getOrUndefined(this.keys);

      const client =
        keys &&
        clients.find((name) => request.headers.get("Authorization") === "Bearer " + keys[name]);

      if (!client) return denied("Access denied", 401);
      const operation = parseOperation(body);

      if (Option.isNone(operation)) return denied("Invalid request", 400);

      return this.ctx.storage.transactionSync(() => this.agent(client, operation.value, time));
    }

    if (path === "/api/workspace") {
      const access = parseAccess(body);

      if (Option.isNone(access)) return denied("Invalid request", 400);
      const { client, enabled } = access.value;
      this.ctx.storage.transactionSync(() => {
        if (enabled) this.sql.exec("UPDATE connections SET enabled=1 WHERE client=?", client);
        else this.revoke(client, time);
      });

      return this.snapshot();
    }

    const change = parseChange(body);

    if (Option.isNone(change)) return new Response(null, { status: 400 });
    const author = "You";
    const edit = change.value;

    if (Change.guards.Ask(edit)) {
      return this.save({
        id: crypto.randomUUID(),
        channel: edit.channel,
        question: { author, body: edit.body, time },
        replies: [],
        closed: false,
      });
    }

    const thread = this.thread(edit.id);

    if (!thread) return new Response(null, { status: 404 });

    if (Change.guards.SetClosed(edit)) {
      if (edit.closed === thread.closed) return Response.json(publicThread(thread));

      return this.save({
        ...releaseClaim(thread, time, "The question was closed."),
        closed: edit.closed,
        resolutions: [...(thread.resolutions ?? []), { author, time, closed: edit.closed }],
      });
    }

    if (thread.closed) return new Response(null, { status: 409 });

    return this.save({
      ...thread,
      replies: [...thread.replies, { author, body: edit.body, time }],
    });
  }
}

export default {
  async fetch(request: Request, env: WebsiteEnv) {
    const url = new URL(request.url);

    if (env.APP_STAGE !== "development") return new Response(null, { status: 404 });

    const origin = request.headers.get("Origin");

    if (!["127.0.0.1", "localhost"].includes(url.hostname) || (origin && origin !== url.origin))
      return new Response(null, { status: 403 });
    const spaces: DurableObjectNamespace = env.WORKSPACES;

    if (["/api/inbox", "/api/workspace", "/api/agent"].includes(url.pathname))
      return spaces.getByName("demo").fetch(request);

    return pilot(request, env, spaces.getByName("pilot"));
  },
};
