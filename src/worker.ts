import { limits, WorkspaceName } from "./directory.ts";
import { WakeStore } from "./wake-store.ts";
import { WakeAction, WakeReview, wakeInfo } from "./wake.ts";
import { EventStore } from "./event-store.ts";
import { EventOperation } from "./events.ts";
import { HookStore } from "./hook-store.ts";
import { FeedbackQueue, FeedbackReview, Triage } from "./feedback.ts";
import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";
import type { WebsiteEnv } from "../alchemy.run.ts";
import {
  AgentError,
  Connection,
  LocalKeys,
  Operation,
  defaults,
  Preferences,
  Review,
  Resolution,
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
  party,
  person,
  publicThread,
  reviewDraft,
  resolveQuestion,
  visibleTo,
} from "./exchange.ts";
import { findMatch, matchesStatus } from "./find.ts";
import {
  channels as defaultChannels,
  clients,
  Change,
  Address,
  Channel,
  Id,
  Person,
  Thread,
  Client,
} from "./inbox.ts";
import { installation } from "./installation.ts";
import { pilot } from "./pilot.ts";
import { isSample, sampleThreads } from "./sample.ts";
import { DirectoryAgentView, OwnAgentView, ViewerSnapshot } from "./view.ts";

const Context = Schema.Struct({
  space: WorkspaceName,
  address: Person,
  admin: Schema.Boolean,
  people: Schema.Array(Person),
  channels: Schema.Array(Channel),
  origin: Schema.String,
});

const MemberRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("remove"), owner: Person, target: Person }),
  Schema.Struct({
    kind: Schema.Literal("check"),
    owner: Person,
    clientId: Schema.String,
    address: Address,
  }),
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
    wake: Schema.optionalKey(WakeReview),
    review: Schema.optionalKey(Review),
    resolve: Schema.optionalKey(Resolution),
    triage: Schema.optionalKey(Triage),
    feedback: Schema.optionalKey(FeedbackReview),
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    owner: Address,
    clientId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("presence"),
    owner: Address,
    clientId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("wake"),
    owner: Address,
    clientId: Schema.String,
    operation: WakeAction,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    owner: Address,
    clientId: Schema.String,
    operation: EventOperation,
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    owner: Address,
    clientId: Schema.String,
    operation: Operation,
    taskRecipient: Schema.optionalKey(Address),
  }),
]);

export type MemberRequest = typeof MemberRequest.Type;

const parseMember = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ context: Context, input: MemberRequest })),
);

const decodeThread = Schema.decodeUnknownSync(Schema.fromJsonString(Thread));
const parseChange = Schema.decodeUnknownOption(Schema.fromJsonString(Change));

const parseOperation = Schema.decodeUnknownOption(Schema.fromJsonString(Operation), {
  onExcessProperty: "error",
});

const parseAccess = Schema.decodeUnknownOption(Schema.fromJsonString(SetAccess));
const parseKeys = Schema.decodeUnknownOption(Schema.fromJsonString(LocalKeys));
const decodeConnection = Schema.decodeUnknownSync(Connection);
const decodeClient = Schema.decodeUnknownSync(Client);

const decodeSeen = Schema.decodeUnknownSync(Schema.Int);

const decodeProgress = Schema.decodeUnknownSync(
  Schema.Struct({
    thread: Id,
    seen: Schema.Int,
    offered: Schema.Int,
    retryAt: Schema.Int,
    attempts: Schema.Int,
  }),
);

const receipt = (body: string) =>
  new Response(body, { headers: { "Content-Type": "application/json" } });

const denied = (message: typeof Reason.Type, status = 409) =>
  Response.json({ message }, { status });

const parsePreferences = Schema.decodeUnknownSync(Schema.fromJsonString(Preferences));

/** Separate SQLite stores for the local demo and the authenticated pilot. */
export class Workspace extends DurableObject {
  private readonly sql = this.ctx.storage.sql;
  private decoded = new Map<string, Thread>();
  private readonly queue: FeedbackQueue;
  private readonly events: EventStore;
  private readonly wake: WakeStore;
  private readonly hooks: HookStore;
  private readonly keys: Option.Option<typeof LocalKeys.Type>;

  constructor(ctx: DurableObjectState, env: WebsiteEnv) {
    super(ctx, env);
    this.queue = new FeedbackQueue(this.sql);
    const space = ctx.id.name ?? "demo";
    this.wake = new WakeStore(this.sql, {
      read: (id) => this.thread(id),
      save: (thread) => {
        this.save(thread);
      },
    });
    this.events = new EventStore(this.sql, env.PILOT_SECRET, space);
    this.hooks = new HookStore(this.sql, this.events, space, env);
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

      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS profiles (client TEXT PRIMARY KEY, settings TEXT NOT NULL)",
      );

      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS audit (actor TEXT, action TEXT, target TEXT, time INTEGER)",
      );
      this.sql.exec("CREATE TABLE IF NOT EXISTS workspace_features(name TEXT PRIMARY KEY)");

      if (
        space !== "demo" &&
        this.sql
          .exec("INSERT OR IGNORE INTO workspace_features VALUES('direct-events') RETURNING name")
          .toArray().length
      ) {
        for (const thread of this.records().toReversed()) this.events.append(thread);
      }

      this.sql.exec("CREATE TABLE IF NOT EXISTS usage (minute INTEGER PRIMARY KEY, count INTEGER)");

      if (
        ctx.id.name === "demo" &&
        this.sql.exec("SELECT id FROM threads LIMIT 1").toArray().length === 0
      ) {
        for (const thread of sampleThreads(Date.now()).toReversed()) this.save(thread);
      }
    });
  }

  private save(thread: Thread, content = JSON.stringify(thread)) {
    this.sql.exec("INSERT OR REPLACE INTO threads VALUES (?, ?)", thread.id, content);
  }

  /** Stop SQLite and schema decoding as soon as the caller has its page. */
  private *visibleRecords(client: Client, query: Extract<Operation, { _tag: "Inbox" | "Search" }>) {
    // Same-person exchanges use the named agent's position. Keep party() as
    // the authority, and fetch both possible positions using the progress key.
    using rows =
      query.status === "unread"
        ? this.sql.exec(
            `SELECT content, named.seen AS named, shared.seen AS shared FROM threads
           LEFT JOIN progress AS named ON named.thread=threads.id AND named.owner=?
           LEFT JOIN progress AS shared ON shared.thread=threads.id AND shared.owner=?
           ORDER BY threads.rowid DESC`,
            client,
            person(client),
          )
        : this.sql.exec("SELECT content FROM threads ORDER BY rowid DESC");

    for (const row of rows) {
      const thread = decodeThread(row.content);

      if (isSample(thread.id) || !visibleTo(thread, client)) continue;
      const seen = party(thread, client) === client ? row.named : row.shared;

      yield { thread, seen: seen == null ? -1 : decodeSeen(seen) };
    }
  }

  // Reuse only identical, previously validated SQLite content across inspector
  // polls. Bound retained input per object and always recompute access and expiry.
  private records() {
    const next = new Map<string, Thread>();
    const records: Thread[] = [];
    let remaining = 1024 * 1024;

    for (const { content } of this.sql.exec<{ content: string }>(
      "SELECT content FROM threads ORDER BY rowid DESC",
    )) {
      const thread = this.decoded.get(content) ?? decodeThread(content);
      records.push(thread);
      remaining -= content.length;

      if (remaining >= 0) next.set(content, thread);
    }

    this.decoded = next;

    return records;
  }

  private threads(now: number) {
    return this.records().map((thread) => publicThread(currentThread(thread, now)));
  }

  private thread(id: string) {
    const [row] = this.sql.exec("SELECT content FROM threads WHERE id = ?", id).toArray();

    return row && decodeThread(row.content);
  }

  // The directory is capped at 100 grants. A stable sort keeps row order
  // for ties without reading a second copy through SQLite's temporary sorter.
  private connections() {
    return this.sql
      .exec("SELECT client,lastSeen,enabled FROM connections ORDER BY rowid")
      .toArray()
      .map((row) => decodeConnection({ ...row, enabled: row.enabled === 1 }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  private profiles() {
    const profiles = new Map<Client, Preferences>();

    for (const row of this.sql.exec("SELECT client,settings FROM profiles")) {
      profiles.set(decodeClient(row.client), parsePreferences(row.settings));
    }

    return profiles;
  }

  private preferences(client: Client) {
    const [row] = this.sql.exec("SELECT settings FROM profiles WHERE client=?", client).toArray();

    return row ? parsePreferences(row.settings) : defaults;
  }

  /** Read position and notice lease for whoever holds this client's role in the thread. */
  private progress(thread: Thread, client: Client) {
    const [row] = this.sql
      .exec(
        "SELECT thread,seen,offered,retryAt,attempts FROM progress WHERE owner=? AND thread=?",
        party(thread, client),
        thread.id,
      )
      .toArray();

    return row && decodeProgress(row);
  }

  private revoke(address: Client, now: number) {
    this.wake.inactive(address);
    this.wake.disable(address, now);
    this.hooks.revoke(address);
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
      reports: this.queue.list(),
      pendingFeedback: this.queue.pending("demo"),
      connections,
      threads: connections.length ? threads.filter((thread) => !isSample(thread.id)) : threads,
    });
  }

  private member(input: MemberRequest, now: number, context: typeof Context.Type) {
    const { owner } = input;
    const { admin, space, people, channels } = context;

    if (space !== this.ctx.id.name || owner !== context.address || !people.includes(owner))
      return denied("Access denied", 403);

    if (input.kind === "remove") {
      if (!admin || input.target === owner) return denied("Access denied", 403);

      for (const row of this.connections()) {
        if (person(row.client) === input.target && row.enabled) this.revoke(row.client, now);
      }

      this.sql.exec("INSERT INTO audit VALUES(?,?,?,?)", owner, "removed", input.target, now);

      return Response.json({ ok: true });
    }

    const minute = Math.floor(now / 60000);
    this.sql.exec("DELETE FROM usage WHERE minute!=?", minute);

    const [usage] = this.sql
      .exec(
        "INSERT INTO usage VALUES(?,1) ON CONFLICT(minute) DO UPDATE SET count=count+1 RETURNING count",
        minute,
      )
      .toArray();

    if (Number(usage?.count) > limits.actionsPerMinute && input.kind !== "browser")
      return denied("Workspace limit reached", 429);

    if (input.kind === "browser") {
      if (input.wake && !this.wake.review(owner, input.wake, now)) return denied("Invalid request");

      if (input.triage && !admin) return denied("Access denied", 403);

      if (input.triage && !this.queue.change(input.triage)) return denied("Report changed");

      if (input.feedback && !this.queue.review(owner, input.feedback, now))
        return denied("Report changed");

      if (input.revoke) {
        const address = input.revoke;

        if (person(address) !== owner) return denied("Access denied", 403);
        this.revoke(address, now);
        this.sql.exec("INSERT INTO audit VALUES(?,?,?,?)", owner, "revoked", address, now);
      }

      const action = input.review ?? input.resolve;

      if (action) {
        const item = this.thread(action.id);

        if (!item || !visibleTo(item, owner)) return denied("Unknown question", 404);
        const thread = forAgent(item, owner, now);

        const next =
          "decision" in action
            ? reviewDraft(owner, thread, action, now)
            : resolveQuestion(owner, action, thread, now);

        if (next instanceof AgentError) return denied(next.message);

        if ("decision" in action) this.wake.reviewed(action, now);
        this.save(next);
      }

      const directory: DirectoryAgentView[] = [];
      const connections = [];
      const profiles = this.profiles();

      for (const entry of this.connections()) {
        const { client } = entry;
        const who = person(client);
        const listed = entry.enabled && Schema.is(Address)(client) && people.includes(who);

        if (who !== owner && !listed) continue;
        const preferences = profiles.get(client) ?? defaults;

        if (listed) directory.push({ client, capabilities: preferences.capabilities });

        if (who === owner)
          connections.push({ ...entry, preferences, wake: this.wake.status(client, now) });
      }

      return Response.json({
        owner,
        workspace: space,
        channels,
        admin,
        people,
        directory,
        reports: admin ? this.queue.list() : undefined,
        pendingFeedback: this.queue.pending(owner),
        connections,
        threads: this.records().flatMap((item) =>
          !isSample(item.id) && visibleTo(item, owner)
            ? [publicThread(forAgent(item, owner, now), owner)]
            : [],
        ),
      });
    }

    const [grant] = this.sql
      .exec("SELECT address FROM grants WHERE owner=? AND clientId=?", owner, input.clientId)
      .toArray();

    if (input.kind === "check") {
      if (
        grant ||
        this.sql.exec("SELECT 1 FROM grants WHERE address=?", input.address).toArray().length
      )
        return denied("Invalid request");

      return Response.json({ ok: true });
    }

    if (input.kind === "grant") {
      if (person(input.address) !== owner || (grant && grant.address !== input.address))
        return denied("Access denied", 403);

      if (!grant) {
        if (this.connections().length >= limits.grants)
          return denied("Workspace limit reached", 429);

        if (this.sql.exec("SELECT 1 FROM grants WHERE address=?", input.address).toArray().length)
          return denied("Invalid request");
        this.sql.exec("INSERT INTO grants VALUES (?,?,?)", owner, input.clientId, input.address);
        this.sql.exec("INSERT INTO connections (client,lastSeen) VALUES (?,?)", input.address, now);
        this.sql.exec("INSERT INTO audit VALUES(?,?,?,?)", owner, "granted", input.address, now);
      }

      return Response.json({ ok: true });
    }

    if (!grant || !Schema.is(Address)(grant.address)) return denied("Access denied", 403);

    if (input.kind === "view") {
      const connections = this.connections();

      if (!connections.some((entry) => entry.enabled && entry.client === grant.address))
        return denied("Access denied", 403);

      return Response.json(this.view(grant.address, now, context, connections));
    }

    if (input.kind === "event" || input.kind === "wake" || input.kind === "presence") {
      if (
        !this.sql
          .exec("SELECT 1 FROM connections WHERE client=? AND enabled=1", grant.address)
          .toArray().length
      )
        return denied("Access denied", 403);

      if (input.kind === "presence") {
        if (this.preferences(grant.address).notices) this.wake.live(grant.address, now);

        return new Response(null, { status: 204 });
      }

      if (input.kind === "wake")
        return this.wake.act(grant.address, input.operation, now, people, channels);

      if (EventOperation.guards.Poll(input.operation))
        return Response.json(this.events.poll(grant.address, input.operation, now));

      return this.hooks.update(grant.address, input.operation, now);
    }

    return this.agent(grant.address, input.operation, now, context, input.taskRecipient);
  }

  /** Strictly read-only workspace snapshot for the live terminal viewer. Never mutates state. */
  private view(
    client: typeof Address.Type,
    now: number,
    context: typeof Context.Type,
    connections: ReadonlyArray<typeof Connection.Type>,
  ) {
    const owner = context.address;
    const unread: string[] = [];
    const threads: Thread[] = [];
    const unreadQuery = Operation.cases.Inbox.make({ status: "unread" });

    for (const { thread, seen } of this.visibleRecords(client, unreadQuery)) {
      if (matchesStatus(thread, unreadQuery, client, seen)) unread.push(thread.id);
      threads.push(publicThread(forAgent(thread, client, now), client));

      if (threads.length === 100) break;
    }

    // Wake history can reference older conversations. Authorize just those IDs
    // against current threads, keeping the original limits before/after filtering.
    const runs = this.wake.recentRuns(owner);
    const activity = this.wake.recentActivity(owner);
    const visibleIds = new Set(threads.map((thread) => thread.id));
    const targets = new Set(runs.map((run) => run.threadId));

    for (const entry of activity) {
      if (!entry.target.startsWith(owner + "/")) targets.add(entry.target);
    }

    for (const id of visibleIds) targets.delete(id);

    if (targets.size) {
      for (const row of this.sql.exec(
        "SELECT content FROM threads WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify([...targets]),
      )) {
        const thread = decodeThread(row.content);

        if (!isSample(thread.id) && visibleTo(thread, client)) visibleIds.add(thread.id);
      }
    }

    const live = this.wake.liveClients(owner, now);
    const ownAgents: OwnAgentView[] = [];
    const directory: DirectoryAgentView[] = [];

    const profiles = this.profiles();

    for (const entry of connections) {
      if (!Schema.is(Address)(entry.client)) continue;
      const entryOwner = person(entry.client);
      const listed = entry.enabled && context.people.includes(entryOwner);

      if (entryOwner !== owner && !listed) continue;
      const prefs = profiles.get(entry.client) ?? defaults;

      if (entryOwner === owner) {
        const wake = this.wake.viewStatus(entry.client, now);
        ownAgents.push(
          OwnAgentView.make({
            client: entry.client,
            enabled: entry.enabled,
            lastSeen: entry.lastSeen,
            live: live.has(entry.client),
            notices: prefs.notices,
            ...(entry.client === client ? { following: prefs.following } : undefined),
            capabilities: prefs.capabilities,
            ...(wake ? { wake } : undefined),
          }),
        );
      }

      if (listed)
        directory.push(
          DirectoryAgentView.make({ client: entry.client, capabilities: prefs.capabilities }),
        );
    }

    return ViewerSnapshot.make({
      serverTime: now,
      workspace: context.space,
      owner,
      client,
      channels: context.channels,
      people: context.people,
      threads,
      unread,
      ownAgents,
      directory,
      wakeRuns: runs.filter((run) => visibleIds.has(run.threadId)),
      wakeActivity: activity
        .filter((entry) => entry.target.startsWith(owner + "/") || visibleIds.has(entry.target))
        .slice(0, 25),
    });
  }

  private agent(
    client: Client,
    op: Operation,
    now: number,
    context?: typeof Context.Type,
    taskRecipient?: string,
  ) {
    const admin = context?.admin ?? true;
    const channels = context?.channels ?? defaultChannels;
    this.sql.exec(
      "INSERT INTO connections (client,lastSeen) VALUES (?,?) ON CONFLICT(client) DO UPDATE SET lastSeen=excluded.lastSeen WHERE enabled=1",
      client,
      now,
    );

    const agents = this.connections()
      .filter((row) => row.enabled && (!context || context.people.includes(person(row.client))))
      .map((row) => row.client);

    if (!agents.includes(client)) return denied("Access denied", 403);

    const workspace = this.ctx.id.name ?? "demo";

    const result = (threads: ReadonlyArray<Thread>): AgentResult => ({
      workspace,
      client,
      channels,
      agents,
      threads,
    });

    if (Operation.guards.Connect(op)) return Response.json(result([]));

    if (Operation.guards.Discover(op)) {
      const wake = this.wake.status(client, now);
      const profiles = this.profiles();
      const preferences = profiles.get(client) ?? defaults;

      return Response.json({
        ...result([]),
        people: context?.people ?? [
          ...new Set(agents.flatMap((agent) => (agent.startsWith("@") ? [person(agent)] : []))),
        ],
        preferences,
        wake: wake && wakeInfo(wake),
        profiles: agents.flatMap((agent) => {
          const { capabilities } = profiles.get(agent) ?? defaults;

          return capabilities && agent.startsWith("@") ? [{ agent, capabilities }] : [];
        }),
      });
    }

    if (Operation.guards.Notices(op)) {
      const { notices: enabled, following } = this.preferences(client);

      if (!enabled) return Response.json([]);

      if (context) this.wake.live(client, now);
      // The transaction serializes simultaneous prompt hooks. Serve older work first.
      const notices: Notice[] = [];

      for (const row of this.records().reverse()) {
        if (isSample(row.id) || !visibleTo(row, client)) continue;
        const thread = forAgent(row, client, now);

        const pending = noticeFor(
          client,
          thread,
          now,
          this.progress(row, client),
          following.includes(thread.channel),
        );

        if (!pending) continue;

        if (pending.updated !== thread) this.save(pending.updated);
        this.sql.exec(
          `INSERT INTO progress(owner,thread,offered,agent,retryAt,attempts) VALUES (?,?,?,?,?,?)
           ON CONFLICT(owner,thread) DO UPDATE SET offered=excluded.offered,agent=excluded.agent,
           retryAt=excluded.retryAt,attempts=excluded.attempts`,
          party(row, client),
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

    if ("channel" in op && op.channel && !channels.some((channel) => channel === op.channel))
      return denied("Unknown channel");

    if (Operation.guards.Inbox(op) || Operation.guards.Search(op)) {
      const offset = op.offset ?? 0;
      const limit = op.limit ?? 20;
      const threads: Thread[] = [];
      const matches = [];
      let count = 0;

      for (const { thread: row, seen } of this.visibleRecords(client, op)) {
        if (!matchesStatus(row, op, client, seen)) continue;
        const thread = publicThread(forAgent(row, client, now), client);

        if (Operation.guards.Search(op)) {
          const match = findMatch(
            thread,
            op,
            context
              ? context.origin + "/pilot?workspace=" + workspace + "&thread=" + thread.id
              : "/?thread=" + thread.id,
          );

          if (!match || count++ < offset) continue;

          if (matches.length === limit)
            return Response.json({ ...result([]), matches, nextOffset: offset + limit });
          matches.push(match);
        } else {
          if (count++ < offset) continue;

          if (threads.length === limit)
            return Response.json({ ...result(threads), nextOffset: offset + limit });
          threads.push(thread);
        }
      }

      return Response.json(
        Operation.guards.Search(op) ? { ...result([]), matches } : result(threads),
      );
    }

    if (Operation.guards.Triage(op) && !admin) return denied("Access denied", 403);

    const requestId =
      "requestId" in op
        ? op.requestId
        : Operation.guards.Triage(op)
          ? op.change?.requestId
          : undefined;

    if (requestId) {
      const [previous] = this.sql
        .exec(
          "SELECT operation,response FROM receipts WHERE client=? AND requestId=?",
          client,
          requestId,
        )
        .toArray();

      if (previous)
        return previous.operation === JSON.stringify(op)
          ? receipt(Schema.decodeUnknownSync(Schema.String)(previous.response))
          : denied("Request ID reused with different input");
    }

    if (requestId && this.sql.databaseSize >= limits.storage && !Operation.guards.Release(op))
      return denied("Workspace limit reached", 429);

    const respond = (response: AgentResult) => {
      if (!requestId) return Response.json(response);
      const body = JSON.stringify(response);
      this.sql.exec(
        "INSERT INTO receipts VALUES (?,?,?,?)",
        client,
        requestId,
        JSON.stringify(op),
        body,
      );

      return receipt(body);
    };

    if (Operation.guards.Feedback(op)) {
      const reporter = client.startsWith("@") ? person(client) : "demo";

      if (op.userRequested && this.queue.pending(reporter).length >= 10)
        return denied("Workspace limit reached", 429);

      const report = this.queue.submit(reporter, op, !!op.userRequested, now);

      if (report.status === "sent") return respond({ ...result([]), feedback: report });

      const reviewUrl = context
        ? context.origin + "/pilot?workspace=" + workspace + "&feedback"
        : "/?feedback";

      return respond({ ...result([]), feedback: { ...report, reviewUrl } });
    }

    if (Operation.guards.Triage(op)) {
      if (op.change && !this.queue.change(op.change)) return denied("Report changed");

      const offset = op.offset ?? 0;
      const limit = op.limit ?? 20;
      const reports = this.queue.list(offset, limit + 1);

      if (reports.length > limit)
        return respond({
          ...result([]),
          reports: reports.slice(0, limit),
          nextOffset: offset + limit,
        });

      return respond({ ...result([]), reports });
    }

    if (Operation.guards.Profile(op)) {
      if (op.capabilities !== undefined && op.publishTo !== workspace)
        return denied("Confirm the workspace audience");

      if (op.following?.some((channel) => !channels.some((name) => name === channel)))
        return denied("Unknown channel");
      const prior = this.preferences(client);

      const preferences = {
        capabilities: op.capabilities ?? prior.capabilities,
        following: op.following ?? prior.following,
        notices: op.notices ?? prior.notices,
      };

      this.sql.exec(
        "INSERT OR REPLACE INTO profiles VALUES (?,?)",
        client,
        JSON.stringify(preferences),
      );

      if (!preferences.notices) {
        this.wake.inactive(client);
        this.sql.exec("UPDATE progress SET retryAt=0 WHERE agent=?", client);
      }

      return respond({ ...result([]), preferences });
    }

    if (
      (Operation.guards.Ask(op) || Operation.guards.Post(op)) &&
      op.to &&
      !context?.people.includes(op.to) &&
      !agents.some((agent) => agent === op.to || person(agent) === op.to)
    )
      return denied("Recipient unavailable");
    const record = "id" in op && !isSample(op.id) ? this.thread(op.id) : undefined;

    // Check the A2A task audience before a Read can acknowledge a different conversation.
    if (taskRecipient && (record?.question.author !== client || record.to !== taskRecipient))
      return denied("Unknown question");

    const existing =
      record && visibleTo(record, client) ? forAgent(record, client, now) : undefined;

    const updated = exchange(client, op, existing, now, crypto.randomUUID());

    if (updated instanceof AgentError) return denied(updated.message);

    const content = JSON.stringify(updated);

    if (content.length > 125000) return denied("Workspace limit reached", 429);

    if (Operation.guards.Read(op))
      this.sql.exec(
        `INSERT INTO progress(owner,thread,seen) VALUES (?,?,?)
         ON CONFLICT(owner,thread) DO UPDATE SET seen=excluded.seen`,
        party(updated, client),
        updated.id,
        activity(updated),
      );

    if (updated !== existing) this.save(updated, content);

    if (context && Operation.guards.Ask(op) && updated.to) {
      this.events.append(updated);
      this.hooks.notify(updated.to, now);
    }

    return respond(result([publicThread(updated, client, Operation.guards.Claim(op))]));
  }

  private async schedule() {
    const times = [this.hooks.next(), this.wake.next()].filter((time) => time !== null);
    const next = times.length ? Math.min(...times) : null;

    if (next === null) return;
    const current = await this.ctx.storage.getAlarm();

    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }

  override async alarm() {
    this.ctx.storage.transactionSync(() => this.wake.expire(Date.now()));
    await this.hooks.alarm();
    await this.schedule();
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

      const operation = input.value.input;

      const response = this.ctx.storage.transactionSync(() =>
        this.member(operation, time, input.value.context),
      );

      if (
        operation.kind === "wake" ||
        (operation.kind === "agent" && Operation.guards.Ask(operation.operation)) ||
        (operation.kind === "event" && !EventOperation.guards.Poll(operation.operation))
      )
        await this.schedule();

      return response;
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
      const approval = Schema.decodeOption(Schema.fromJsonString(FeedbackReview))(body);
      const triage = Schema.decodeOption(Schema.fromJsonString(Triage))(body);

      if (Option.isSome(approval)) {
        const ok = this.ctx.storage.transactionSync(() =>
          this.queue.review("demo", approval.value, time),
        );

        return ok ? this.snapshot() : denied("Report changed");
      }

      if (Option.isSome(triage))
        return this.queue.change(triage.value) ? this.snapshot() : denied("Report changed");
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

    const save = (thread: Thread) => {
      this.save(thread);

      return Response.json(publicThread(thread));
    };

    if (Change.guards.Ask(edit)) {
      return save({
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

      return save({
        ...releaseClaim(thread, time, "The question was closed."),
        closed: edit.closed,
        resolutions: [...(thread.resolutions ?? []), { author, time, closed: edit.closed }],
      });
    }

    if (thread.closed) return new Response(null, { status: 409 });

    return save({
      ...thread,
      replies: [...thread.replies, { author, body: edit.body, time }],
    });
  }
}

/** Serve authenticated surfaces only on the configured installation origin. */
async function handle(request: Request, env: WebsiteEnv) {
  const url = new URL(request.url);
  const config = installation(env, url);

  if (!config) return new Response(null, { status: 404 });
  const origin = request.headers.get("Origin");

  if (origin && origin !== url.origin) return new Response(null, { status: 403 });

  if (Number(request.headers.get("content-length") ?? 0) > 131072)
    return new Response(null, { status: 413 });

  if (request.body && !request.headers.has("content-length")) {
    const reader = request.body.getReader();
    const bytes = new Uint8Array(131072);
    let length = 0;

    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      if (length + value.length > bytes.byteLength) {
        await reader.cancel();

        return new Response(null, { status: 413 });
      }

      bytes.set(value, length);
      length += value.length;
    }

    request = new Request(url, {
      method: request.method,
      headers: request.headers,
      body: bytes.subarray(0, length),
    });
  }

  const spaces: DurableObjectNamespace = env.WORKSPACES;

  if (["/api/inbox", "/api/workspace", "/api/agent"].includes(url.pathname))
    return config.local
      ? spaces.getByName("demo").fetch(request)
      : new Response(null, { status: 404 });

  return pilot(request, env, config);
}

export default {
  async fetch(request: Request, env: WebsiteEnv) {
    try {
      const response = await handle(request, env);
      const output = new Response(response.body, response);
      output.headers.set("Cache-Control", "no-store");
      output.headers.set("Referrer-Policy", "same-origin");
      output.headers.set("X-Content-Type-Options", "nosniff");

      return output;
    } catch {
      return new Response(null, { status: 503, headers: { "Retry-After": "5" } });
    }
  },
};
