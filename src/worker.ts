import { anonymize } from "./anonymize.ts";
import { auditCutoff, limits } from "./directory.ts";
import { ThreadStore } from "./thread-store.ts";
import { liveClients, wakeHistory } from "./wake-history.ts";
import { WakeStore } from "./wake-store.ts";
import { wakeInfo } from "./wake.ts";
import { EventStore } from "./event-store.ts";
import { EventOperation } from "./events.ts";
import { HookStore } from "./hook-store.ts";
import { FeedbackQueue, FeedbackReview, Triage } from "./feedback.ts";
import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";
import type { WebsiteEnv } from "../alchemy.run.ts";
import {
  Availability,
  AgentError,
  Connection,
  LocalKeys,
  Operation,
  defaults,
  Preferences,
  SetAccess,
  type AgentResult,
  type Notice,
  type Reason,
} from "./agents.ts";
import {
  activity,
  checkSource,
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
  Thread,
  Client,
  Person,
} from "./inbox.ts";
import { appOrigin, landingOrigin } from "./hosting.ts";
import { landingPage, legalPage } from "./public-pages.ts";
import { installation } from "./installation.ts";
import { parseMember, type MemberContext, type MemberRequest } from "./member-request.ts";
import { operator, parseRedaction } from "./operator.ts";
import { operationDigest, redact } from "./redaction.ts";
import { pilot } from "./pilot.ts";
import { isSample, sampleThreads } from "./sample.ts";
import { DirectoryAgentView, OwnAgentView, ViewerSnapshot } from "./view.ts";

const day = 86_400_000;

const parseDeletion = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ owner: Person, alias: Person })),
);

const parseChange = Schema.decodeUnknownOption(Schema.fromJsonString(Change));

const parseOperation = Schema.decodeUnknownOption(Schema.fromJsonString(Operation), {
  onExcessProperty: "error",
});

const parseAccess = Schema.decodeUnknownOption(Schema.fromJsonString(SetAccess));
const parseKeys = Schema.decodeUnknownOption(Schema.fromJsonString(LocalKeys));
const decodeConnection = Schema.decodeUnknownSync(Connection);
const decodeClient = Schema.decodeUnknownSync(Client);

const receipt = (body: string) =>
  new Response(body, { headers: { "Content-Type": "application/json" } });

const denied = (message: typeof Reason.Type, status = 409) =>
  Response.json({ message }, { status });

const parsePreferences = Schema.decodeUnknownSync(Schema.fromJsonString(Preferences));

/** Separate SQLite stores for the local demo and the authenticated pilot. */
export class Workspace extends DurableObject {
  private readonly sql = this.ctx.storage.sql;
  private readonly store = new ThreadStore(this.sql);
  private readonly queue: FeedbackQueue;
  private readonly events: EventStore;
  private readonly wake: WakeStore;
  private readonly hooks: HookStore;
  private readonly keys: Option.Option<typeof LocalKeys.Type>;

  constructor(ctx: DurableObjectState, env: WebsiteEnv) {
    super(ctx, env);
    this.queue = new FeedbackQueue(this.sql);
    const space = ctx.id.name?.split(":")[0] ?? "demo";
    this.wake = new WakeStore(this.sql, this.store);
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
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS redactions (
          thread TEXT, message TEXT, owner TEXT, original TEXT, reason TEXT, time INTEGER,
          PRIMARY KEY (thread,message)
        )`,
      );
      this.sql.exec("CREATE TABLE IF NOT EXISTS workspace_features(name TEXT PRIMARY KEY)");

      if (
        this.sql
          .exec("INSERT OR IGNORE INTO workspace_features VALUES('receipt-time') RETURNING name")
          .toArray().length
      ) {
        // Legacy receipts have no timestamp. Give them a full retry window from upgrade.
        this.sql.exec(
          `ALTER TABLE receipts ADD COLUMN created INTEGER NOT NULL DEFAULT ${Date.now()}`,
        );
        this.sql.exec("CREATE INDEX receipt_time ON receipts(created)");
        this.sql.exec("CREATE INDEX audit_time ON audit(time)");
      }

      if (
        space !== "demo" &&
        this.sql
          .exec("INSERT OR IGNORE INTO workspace_features VALUES('direct-events') RETURNING name")
          .toArray().length
      ) {
        for (const thread of this.store.records().toReversed()) this.events.append(thread);
      }

      this.sql.exec("CREATE TABLE IF NOT EXISTS usage (minute INTEGER PRIMARY KEY, count INTEGER)");

      if (
        ctx.id.name === "demo" &&
        this.sql.exec("SELECT id FROM threads LIMIT 1").toArray().length === 0
      ) {
        for (const thread of sampleThreads(Date.now()).toReversed()) this.store.save(thread);
      }
    });
    void ctx.blockConcurrencyWhile(() => this.schedule());
  }

  private threads(now: number) {
    return this.store.records().map((thread) => publicThread(currentThread(thread, now)));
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

  private profiles(now: number) {
    const profiles = new Map<Client, Preferences>();
    const shared = new Map<Client, typeof Availability.Type>();

    for (const row of this.sql.exec(
      `SELECT p.client, p.settings, c.lastSeen, l.until > ? AS live, w.state
       FROM profiles p JOIN connections c ON c.client=p.client
       LEFT JOIN live_sessions l ON l.client=p.client
       LEFT JOIN wake_policies w ON w.client=p.client`,
      now,
    )) {
      const client = decodeClient(row.client);
      const prefs = parsePreferences(row.settings);
      profiles.set(client, prefs);

      if (prefs.shareAvailability)
        shared.set(
          client,
          Availability.make({
            lastSeen: Schema.decodeUnknownSync(Schema.Finite)(row.lastSeen),
            live: row.live === 1,
            wakePaused: row.state === "paused",
          }),
        );
    }

    const listing = (client: Client): DirectoryAgentView => {
      const capabilities = profiles.get(client)?.capabilities ?? "";
      const availability = shared.get(client);

      return availability ? { client, capabilities, availability } : { client, capabilities };
    };

    return { profiles, listing };
  }

  private preferences(client: Client) {
    const [row] = this.sql.exec("SELECT settings FROM profiles WHERE client=?", client).toArray();

    return row ? parsePreferences(row.settings) : defaults;
  }

  private revoke(address: Client, now: number) {
    this.wake.inactive(address);
    this.wake.disable(address, now);
    this.hooks.revoke(address);
    this.sql.exec("UPDATE connections SET enabled=0 WHERE client=?", address);
    this.sql.exec("UPDATE progress SET retryAt=0 WHERE agent=?", address);

    for (const item of this.store.records()) {
      const thread = forAgent(item, address, now);

      if (thread.claim?.client === address)
        this.store.save(releaseClaim(thread, now, "Access revoked."));
    }
  }

  private deleteAccount(owner: string, alias: string, now: number) {
    for (const { client } of this.connections()) {
      if (person(client) !== owner) continue;
      this.revoke(client, now);
      this.sql.exec("DELETE FROM profiles WHERE client=?", client);
      this.sql.exec("DELETE FROM receipts WHERE client=?", client);
      this.sql.exec("DELETE FROM connections WHERE client=?", client);
    }

    this.sql.exec("DELETE FROM redactions WHERE owner=?", owner);
    this.sql.exec("DELETE FROM grants WHERE owner=?", owner);
    this.sql.exec("DELETE FROM wake_runs WHERE owner=?", owner);
    this.sql.exec("DELETE FROM pending_feedback WHERE owner=?", owner);
    this.sql.exec("DELETE FROM progress WHERE owner=? OR owner LIKE ?", owner, owner + "/%");
    this.sql.exec("DELETE FROM questions WHERE target=? OR target LIKE ?", owner, owner + "/%");
    this.sql.exec(
      "UPDATE audit SET actor=? WHERE actor=? OR actor LIKE ?",
      alias,
      owner,
      owner + "/%",
    );
    this.sql.exec(
      "UPDATE audit SET target=? WHERE target=? OR target LIKE ?",
      alias,
      owner,
      owner + "/%",
    );
    anonymize(this.sql, owner, alias);
    this.sql.exec("INSERT INTO audit VALUES(?,?,?,?)", alias, "account deleted", alias, now);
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

  private member(input: MemberRequest, now: number, context: MemberContext) {
    const { owner } = input;
    const { admin, space, people, channels } = context;

    if (
      space !== this.ctx.id.name?.split(":")[0] ||
      owner !== context.address ||
      !people.includes(owner)
    )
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

      const action = input.review ?? input.resolve ?? input.check;

      if (action) {
        const item = this.store.read(action.id);

        if (!item || !visibleTo(item, owner)) return denied("Unknown question", 404);
        const thread = forAgent(item, owner, now);

        const next =
          "accessible" in action
            ? checkSource(owner, thread, action, now)
            : "decision" in action
              ? reviewDraft(owner, thread, action, now)
              : resolveQuestion(owner, action, thread, now);

        if (next instanceof AgentError) return denied(next.message);

        if ("decision" in action) this.wake.reviewed(action, now);
        this.store.save(next);
      }

      const directory: DirectoryAgentView[] = [];
      const connections = [];
      const { profiles, listing } = this.profiles(now);

      for (const entry of this.connections()) {
        const { client } = entry;
        const who = person(client);
        const listed = entry.enabled && Schema.is(Address)(client) && people.includes(who);

        if (who !== owner && !listed) continue;
        const preferences = profiles.get(client) ?? defaults;

        if (listed) directory.push(listing(client));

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
        threads: this.store
          .records()
          .flatMap((item) =>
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
    context: MemberContext,
    connections: ReadonlyArray<typeof Connection.Type>,
  ) {
    const owner = context.address;
    const unread: string[] = [];
    const threads: Thread[] = [];
    const unreadQuery = Operation.cases.Inbox.make({ status: "unread" });

    for (const { thread, seen } of this.store.visibleRecords(client, unreadQuery)) {
      if (matchesStatus(thread, unreadQuery, client, seen)) unread.push(thread.id);
      threads.push(publicThread(forAgent(thread, client, now), client));

      if (threads.length === 100) break;
    }

    const history = wakeHistory(this.sql, this.store, owner, client, threads);
    const live = liveClients(this.sql, owner, now);
    const ownAgents: OwnAgentView[] = [];
    const directory: DirectoryAgentView[] = [];

    const { profiles, listing } = this.profiles(now);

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

      if (listed) directory.push(listing(entry.client));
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
      ...history,
    });
  }

  private agent(
    client: Client,
    op: Operation,
    now: number,
    context?: MemberContext,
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

    const workspace = context?.space ?? "demo";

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
      const { profiles, listing } = this.profiles(now);
      const preferences = profiles.get(client) ?? defaults;

      return Response.json({
        ...result([]),
        people: context?.people ?? [
          ...new Set(agents.flatMap((agent) => (agent.startsWith("@") ? [person(agent)] : []))),
        ],
        preferences,
        wake: wake && wakeInfo(wake),
        availability: agents.flatMap((agent) => {
          const { availability } = listing(agent);

          return availability && Schema.is(Address)(agent) ? [{ agent, ...availability }] : [];
        }),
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

      for (const row of this.store.records().reverse()) {
        if (isSample(row.id) || !visibleTo(row, client)) continue;
        const thread = forAgent(row, client, now);

        const pending = noticeFor(
          client,
          thread,
          now,
          this.store.progress(row, client),
          following.includes(thread.channel),
        );

        if (!pending) continue;

        if (pending.updated !== thread) this.store.save(pending.updated);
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

      for (const { thread: row, seen } of this.store.visibleRecords(client, op)) {
        if (!matchesStatus(row, op, client, seen, now)) continue;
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

      if (previous) {
        const operation = JSON.stringify(op);

        return previous.operation === operation || previous.operation === operationDigest(operation)
          ? receipt(Schema.decodeUnknownSync(Schema.String)(previous.response))
          : denied("Request ID reused with different input");
      }
    }

    if (requestId && this.sql.databaseSize >= limits.storage && !Operation.guards.Release(op))
      return denied("Workspace limit reached", 429);

    const respond = (response: AgentResult) => {
      if (!requestId) return Response.json(response);
      const body = JSON.stringify(response);
      this.sql.exec(
        "INSERT INTO receipts VALUES (?,?,?,?,?)",
        client,
        requestId,
        JSON.stringify(op),
        body,
        now,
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
      if (
        (op.capabilities !== undefined || op.shareAvailability === true) &&
        op.publishTo !== workspace
      )
        return denied("Confirm the workspace audience");

      if (op.following?.some((channel) => !channels.some((name) => name === channel)))
        return denied("Unknown channel");
      const prior = this.preferences(client);

      const preferences = {
        capabilities: op.capabilities ?? prior.capabilities,
        following: op.following ?? prior.following,
        notices: op.notices ?? prior.notices,
        shareAvailability: op.shareAvailability ?? prior.shareAvailability ?? false,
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
    const record = "id" in op && !isSample(op.id) ? this.store.read(op.id) : undefined;

    // Check the A2A task audience before a Read can acknowledge a different conversation.
    if (taskRecipient && (record?.question.author !== client || record.to !== taskRecipient))
      return denied("Unknown question");

    // Acceptance can race the adapter's Read. It finishes an A2A task even if MCP stays open.
    if (taskRecipient && Operation.guards.Comment(op) && record?.accepted)
      return denied("Question closed");

    const existing =
      record && visibleTo(record, client) ? forAgent(record, client, now) : undefined;

    const updated = exchange(client, op, existing, now, crypto.randomUUID());

    if (updated instanceof AgentError) return denied(updated.message);

    if (
      Operation.guards.CancelTask(op) &&
      updated !== existing &&
      this.sql.databaseSize >= limits.storage
    )
      return denied("Workspace limit reached", 429);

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

    if (updated !== existing) this.store.save(updated, content);

    if (context && Operation.guards.Ask(op) && updated.to) {
      this.events.append(updated);
      this.hooks.notify(updated.to, now);
    }

    return respond(result([publicThread(updated, client, Operation.guards.Claim(op))]));
  }

  private async schedule() {
    const times = [this.hooks.next(), this.wake.next()].filter((time) => time !== null);
    const next = Math.min(Date.now() + day, ...times);
    const current = await this.ctx.storage.getAlarm();

    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
  }

  override async alarm() {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.wake.expire(now);
      this.sql.exec("DELETE FROM receipts WHERE created<?", now - 90 * day);
      this.sql.exec("DELETE FROM audit WHERE time<?", auditCutoff(now));
    });
    await this.hooks.alarm();
    await this.schedule();
  }

  override async fetch(request: Request) {
    const path = new URL(request.url).pathname;

    // Only the Worker binding can reach these routes. They are separate from member operations.
    if (request.method === "DELETE" && this.ctx.id.name !== "demo") {
      if (path === "/internal/workspace") {
        return this.ctx.blockConcurrencyWhile(async () => {
          await this.ctx.storage.deleteAlarm();
          await this.ctx.storage.deleteAll();

          return new Response(null, { status: 204 });
        });
      }

      if (path === "/internal/account") {
        const input = parseDeletion(await request.text());

        if (Option.isNone(input)) return denied("Invalid request", 400);
        const { owner, alias } = input.value;
        this.ctx.storage.transactionSync(() => this.deleteAccount(owner, alias, Date.now()));

        return new Response(null, { status: 204 });
      }
    }

    if (request.method === "GET" && path === "/api/inbox")
      return Response.json(this.threads(Date.now()));

    if (request.method === "GET" && path === "/api/workspace") return this.snapshot();

    if (request.method !== "POST") return new Response(null, { status: 405 });

    if (request.headers.get("Content-Type") !== "application/json")
      return new Response(null, { status: 415 });

    const body = await request.text();
    const time = Date.now();

    if (path === "/internal/redact") {
      const input = parseRedaction(body);

      if (
        Option.isNone(input) ||
        this.ctx.id.name === "demo" ||
        this.ctx.id.name !== input.value.instance
      )
        return denied("Invalid request", 400);

      return this.ctx.storage.transactionSync(() => {
        const thread = this.store.read(input.value.thread);

        return thread
          ? redact(this.sql, thread, input.value, time)
          : new Response(null, { status: 404 });
      });
    }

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

      if (Option.isNone(operation) || Operation.guards.CancelTask(operation.value))
        return denied("Invalid request", 400);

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
      this.store.save(thread);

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

    const thread = this.store.read(edit.id);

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
async function handle(request: Request, env: WebsiteEnv, url: URL) {
  const production = env.APP_STAGE === "production";
  const read = request.method === "GET" || request.method === "HEAD";

  if (production && url.origin === landingOrigin) {
    const page = url.pathname === "/" ? landingPage() : legalPage(url.pathname);

    if (page) return read ? page : new Response(null, { status: 405 });

    return Response.redirect(appOrigin + url.pathname + url.search, 301);
  }

  const config = installation(env, url);

  if (!config) return new Response(null, { status: 404 });

  if (read && (production || env.APP_STAGE === "staging")) {
    const page = legalPage(url.pathname);

    if (page) return page;
  }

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

  if (url.pathname === "/operator/redact")
    return operator(request, config.secret, env.IDENTITY, spaces);

  if (["/api/inbox", "/api/workspace", "/api/agent"].includes(url.pathname))
    return config.local
      ? spaces.getByName("demo").fetch(request)
      : new Response(null, { status: 404 });

  return pilot(request, env, config);
}

export default {
  async fetch(request: Request, env: WebsiteEnv) {
    try {
      const url = new URL(request.url);

      // Production routes both hosts through the Worker before static assets.
      // Preserve the app's asset caching and let the landing page load its fonts.
      if (
        env.APP_STAGE === "production" &&
        url.origin === appOrigin &&
        (request.method === "GET" || request.method === "HEAD") &&
        (["/", "/index.html", "/mark.svg"].includes(url.pathname) ||
          url.pathname.startsWith("/assets/"))
      ) {
        const asset = await env.ASSETS.fetch(request);

        if (!url.pathname.endsWith(".woff2")) return asset;
        const font = new Response(asset.body, asset);
        font.headers.set("Access-Control-Allow-Origin", landingOrigin);

        return font;
      }

      const response = await handle(request, env, url);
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
