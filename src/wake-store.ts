import { createHash, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import { AgentError, Operation, type Review } from "./agents.ts";
import { limits } from "./directory.ts";
import { exchange, forAgent, party, person, releaseClaim } from "./exchange.ts";
import { Address, Id, type Thread } from "./inbox.ts";
import { budget, eligibility, sender } from "./wake-decision.ts";
import {
  PolicySummary,
  WakeAction,
  WakeResult,
  WakeStatus,
  binding,
  type WakeReview,
  type WakeReason,
} from "./wake.ts";
import { WakeActivityView, WakeRunView, wakeView, type WakeView } from "./view.ts";

const decodePolicy = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Id,
    digest: binding,
    state: WakeStatus.fields.state,
    policy: Schema.fromJsonString(PolicySummary),
    reason: WakeStatus.fields.reason,
    updated: Schema.Int,
  }),
);

const decodeRun = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Id,
    client: Address,
    owner: Address,
    claimId: Id,
    until: Schema.Int,
    deadline: Schema.Int,
    state: Schema.Literals(["reserved", "active", "stopped", "draft"]),
    draft: Schema.NullOr(Id),
    receipt: Schema.NullOr(binding),
  }),
);

const decodeUsage = Schema.decodeUnknownSync(
  Schema.Struct({ runs: Schema.Int, active: Schema.Int, cents: Schema.Int }),
);

const decodeRecentRun = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Id,
    client: Address,
    state: WakeRunView.fields.state,
    started: Schema.NullOr(Schema.Int),
    until: Schema.Int,
    cents: Schema.Int,
  }),
);

const parseActivity = Schema.decodeUnknownOption(WakeActivityView);

const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const refused = () => new Response(null, { status: 403 });
const conflict = () => new Response(null, { status: 409 });
const reply = WakeResult.cases;

type Run = ReturnType<typeof decodeRun>;

interface Threads {
  read(id: string): Thread | undefined;
  save(thread: Thread): void;
}

/** All methods run inside the workspace's synchronous SQLite transaction. */
export class WakeStore {
  private readonly sql: SqlStorage;
  private readonly threads: Threads;

  constructor(sql: SqlStorage, threads: Threads) {
    this.sql = sql;
    this.threads = threads;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS wake_policies(client TEXT PRIMARY KEY, id TEXT, digest TEXT, policy TEXT, state TEXT, reason TEXT, updated INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS wake_runs(owner TEXT, id TEXT, client TEXT, claimId TEXT UNIQUE, state TEXT, until INTEGER, deadline INTEGER, started INTEGER, cents INTEGER, draft TEXT, receipt TEXT, PRIMARY KEY(owner,id))",
    );
    sql.exec("CREATE INDEX IF NOT EXISTS wake_active ON wake_runs(state,until)");
    sql.exec("CREATE INDEX IF NOT EXISTS wake_usage ON wake_runs(owner,started)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS live_sessions(client TEXT PRIMARY KEY, owner TEXT, until INTEGER)",
    );
  }

  private audit(client: string, action: string, target: string, now: number) {
    this.sql.exec("INSERT INTO audit VALUES(?,?,?,?)", client, action, target, now);
  }

  private config(client: string) {
    const [row] = this.sql.exec("SELECT * FROM wake_policies WHERE client=?", client).toArray();

    return row && decodePolicy(row);
  }

  private note(client: string, reason: WakeReason, now: number) {
    this.sql.exec(
      "UPDATE wake_policies SET reason=?,updated=? WHERE client=? AND reason!=?",
      reason,
      now,
      client,
      reason,
    );
  }

  private usage(owner: string, now: number) {
    return decodeUsage(
      this.sql
        .exec(
          "SELECT COUNT(*) AS runs, COALESCE(SUM(cents),0) AS cents, COALESCE(SUM(state IN ('reserved','active')),0) AS active FROM wake_runs WHERE owner=? AND (started>? OR state='reserved')",
          owner,
          now - 86400000,
        )
        .one(),
    );
  }

  status(client: string, now: number): WakeStatus | undefined {
    const config = this.config(client);

    if (!config) return;
    const { id, state, policy, reason, updated } = config;

    const waiting = reason === "Draft awaiting review";

    const pending =
      waiting &&
      this.sql
        .exec(
          "SELECT 1 FROM wake_runs WHERE client=? AND state='draft' AND until>? LIMIT 1",
          client,
          now,
        )
        .toArray().length;

    return {
      id,
      state,
      policy,
      reason: waiting && !pending ? "Draft expired" : reason,
      updated,
      ...this.usage(person(client), now),
    };
  }

  /** Read-only wake projection for the terminal viewer. Never mutates storage. */
  viewStatus(client: string, now: number): WakeView | undefined {
    const config = this.config(client);

    if (!config) return;
    const { id, state, policy, reason, updated } = config;
    const waiting = reason === "Draft awaiting review";

    const pending =
      waiting &&
      this.sql
        .exec(
          "SELECT 1 FROM wake_runs WHERE client=? AND state='draft' AND until>? LIMIT 1",
          client,
          now,
        )
        .toArray().length;

    const usage = decodeUsage(
      this.sql
        .exec(
          "SELECT COUNT(*) AS runs, COALESCE(SUM(cents),0) AS cents, COALESCE(SUM(state IN ('reserved','active') AND until>?),0) AS active FROM wake_runs WHERE owner=? AND (started>? OR (state='reserved' AND until>?))",
          now,
          person(client),
          now - 86400000,
          now,
        )
        .one(),
    );

    return wakeView({
      id,
      state,
      policy,
      reason: waiting && !pending ? "Draft expired" : reason,
      updated,
      ...usage,
    });
  }

  liveClients(owner: string, now: number) {
    const active = new Set<string>();

    for (const row of this.sql
      .exec("SELECT client FROM live_sessions WHERE owner=? AND until>?", owner, now)
      .toArray()) {
      if (Schema.is(Address)(row.client)) active.add(row.client);
    }

    return active;
  }

  recentRuns(owner: string, visible: ReadonlySet<string>, limit = 20): ReadonlyArray<WakeRunView> {
    const runs: WakeRunView[] = [];

    for (const row of this.sql
      .exec(
        "SELECT id,client,state,started,until,cents FROM wake_runs WHERE owner=? ORDER BY COALESCE(started,until) DESC LIMIT ?",
        owner,
        limit,
      )
      .toArray()) {
      const parsed = decodeRecentRun(row);

      if (!visible.has(parsed.id)) continue;
      runs.push(
        WakeRunView.make({
          threadId: parsed.id,
          client: parsed.client,
          state: parsed.state,
          started: parsed.started,
          until: parsed.until,
          cents: parsed.cents,
        }),
      );
    }

    return runs;
  }

  recentActivity(
    owner: string,
    visible: ReadonlySet<string>,
    limit = 25,
  ): ReadonlyArray<WakeActivityView> {
    const entries: WakeActivityView[] = [];

    for (const row of this.sql
      .exec(
        "SELECT actor,action,target,time FROM audit WHERE actor LIKE ? ORDER BY time DESC, rowid DESC LIMIT 60",
        owner + "/%",
      )
      .toArray()) {
      const parsed = parseActivity(row);

      if (Option.isNone(parsed)) continue;
      const item = parsed.value;

      if (!item.target.startsWith(owner + "/") && !visible.has(item.target)) continue;
      entries.push(item);

      if (entries.length === limit) break;
    }

    return entries;
  }

  reviewed(review: typeof Review.Type, now: number) {
    const [row] = this.sql
      .exec(
        "UPDATE wake_runs SET until=? WHERE id=? AND draft=? RETURNING client",
        now,
        review.id,
        review.draftId,
      )
      .toArray();

    if (!row || !Schema.is(Address)(row.client)) return;
    const status = this.config(row.client);

    if (
      status?.state === "on" &&
      !this.sql
        .exec(
          "SELECT 1 FROM wake_runs WHERE client=? AND state='draft' AND until>? LIMIT 1",
          row.client,
          now,
        )
        .toArray().length
    )
      this.note(
        row.client,
        review.decision === "approve" ? "Draft approved" : "Draft discarded",
        now,
      );
  }

  live(client: string, now: number) {
    this.sql.exec(
      "INSERT OR REPLACE INTO live_sessions VALUES(?,?,?)",
      client,
      person(client),
      now + 60000,
    );
  }

  inactive(client: string) {
    this.sql.exec("DELETE FROM live_sessions WHERE client=?", client);
  }

  private stop(row: Run, now: number, reason: WakeReason, retry = false) {
    const current = this.threads.read(row.id);

    if (current) {
      const thread = forAgent(current, row.client, now);

      if (thread.claim?.id === row.claimId || !thread.claim)
        this.threads.save(releaseClaim(thread, now, "Responder stopped."));
    }

    if (retry && row.state === "reserved")
      this.sql.exec("DELETE FROM wake_runs WHERE claimId=?", row.claimId);
    else this.sql.exec("UPDATE wake_runs SET state='stopped' WHERE claimId=?", row.claimId);
    this.note(row.client, reason, now);
    this.audit(row.client, reason, row.id, now);
  }

  private halt(client: string, now: number) {
    for (const row of this.sql
      .exec("SELECT * FROM wake_runs WHERE client=? AND state IN ('reserved','active')", client)
      .toArray()) {
      this.stop(decodeRun(row), now, "Cancelled", true);
    }
  }

  disable(client: string, now: number) {
    this.halt(client, now);
    this.sql.exec("DELETE FROM wake_policies WHERE client=?", client);
    this.audit(client, "wake disabled", client, now);
  }

  expire(now: number) {
    for (const row of this.sql
      .exec("SELECT * FROM wake_runs WHERE state IN ('reserved','active') AND until<=?", now)
      .toArray()) {
      const run = decodeRun(row);
      this.stop(run, now, now >= run.deadline ? "Timed out" : "Interrupted", true);
    }
  }

  next() {
    const row = this.sql
      .exec("SELECT MIN(until) AS time FROM wake_runs WHERE state IN ('reserved','active')")
      .one();

    return Schema.is(Schema.Int)(row.time) ? row.time : null;
  }

  private transition(client: string, state: "on" | "paused", now: number) {
    if (state === "paused") this.halt(client, now);
    this.sql.exec(
      "UPDATE wake_policies SET state=?,reason=?,updated=? WHERE client=?",
      state,
      state === "on" ? "Ready" : "Paused",
      now,
      client,
    );
    this.audit(client, "wake " + state, client, now);
  }

  /** Approval is a signed-in browser action for one exact, immutable proposal. */
  review(owner: string, review: WakeReview, now: number) {
    const { agent } = review;
    const current = this.config(agent);

    if (person(agent) !== owner || !current || current.id !== review.policyId) return false;

    if (review.wake === "disable") this.disable(agent, now);
    else if (review.wake === "approve" && current.state === "pending")
      this.transition(agent, "on", now);
    else if (review.wake === "pause" && current.state === "on")
      this.transition(agent, "paused", now);
    else return false;

    return true;
  }

  /** The recipient's own read or foreground session takes priority over unattended work. */
  private busy(thread: Thread, client: string, now: number): WakeReason | undefined {
    const owner = person(client);

    if (
      this.sql
        .exec(
          "SELECT 1 FROM progress WHERE owner=? AND thread=? AND seen>=0",
          party(thread, client),
          thread.id,
        )
        .toArray().length
    )
      return "Already read";

    if (
      thread.to &&
      this.sql
        .exec(
          "SELECT 1 FROM live_sessions WHERE owner=? AND until>? AND (client=? OR owner=?)",
          owner,
          now,
          thread.to,
          thread.to,
        )
        .toArray().length
    )
      return "Active work session";
  }

  private reserve(
    client: string,
    policy: PolicySummary,
    now: number,
    people: readonly string[],
    id?: string,
  ) {
    const owner = person(client);

    const idle = (reason: WakeReason) => {
      this.note(client, reason, now);

      return Response.json(reply.Idle.make({ reason }));
    };

    if (this.sql.databaseSize >= limits.storage) return idle("Storage limit");
    const usage = this.usage(owner, now);
    const exhausted = budget(policy.limits, usage);

    if (exhausted) return idle(exhausted);

    const candidates = id
      ? [{ id }]
      : this.sql
          .exec(
            "SELECT q.id FROM questions q LEFT JOIN wake_runs r ON r.owner=? AND q.id=r.id WHERE q.target IN (?,?) AND r.id IS NULL AND q.instant>=? ORDER BY q.seq",
            owner,
            client,
            owner,
            now - policy.lookbackHours * 3600000,
          )
          .toArray();

    let last: WakeReason = "No new direct questions";

    for (const item of candidates) {
      if (!Schema.is(Id)(item.id)) continue;
      const saved = this.threads.read(item.id);

      if (!saved || (saved.to !== client && saved.to !== owner)) continue;
      const thread = forAgent(saved, client, now);
      const reason = eligibility(thread, client, policy, now, people);

      if (reason) {
        last = reason;
        continue;
      }

      if (
        this.sql.exec("SELECT 1 FROM wake_runs WHERE owner=? AND id=?", owner, item.id).toArray()
          .length
      ) {
        last = "Already attempted";
        continue;
      }

      if (thread.claim) {
        last = "Already claimed";
        continue;
      }

      const busy = this.busy(thread, client, now);

      if (busy) {
        last = busy;
        continue;
      }

      const claimId = crypto.randomUUID();

      const claimed = exchange(
        client,
        Operation.cases.Claim.make({ id: thread.id, requestId: claimId }),
        thread,
        now,
        claimId,
        15,
      );

      if (claimed instanceof AgentError || !claimed.claim) continue;
      const { expires } = claimed.claim;
      this.threads.save(claimed);
      this.sql.exec(
        "INSERT INTO wake_runs(owner,id,client,claimId,state,until,deadline,cents) VALUES(?,?,?,?,'reserved',?,?,?)",
        owner,
        thread.id,
        client,
        claimId,
        expires,
        expires,
        policy.limits.perRunCents,
      );
      this.audit(client, "wake claimed", thread.id, now);
      this.note(client, "Reserved", now);

      return Response.json(
        reply.Reserved.make({ id: thread.id, claimId, body: thread.question.body, expires }),
      );
    }

    if (last === "No new direct questions" && !id)
      return Response.json(reply.Idle.make({ reason: last }));

    return idle(last);
  }

  act(
    client: string,
    input: WakeAction,
    now: number,
    people: readonly string[],
    channels: readonly string[],
  ) {
    this.expire(now);
    const current = this.config(client);

    const state = () =>
      Response.json(reply.State.make({ status: this.status(client, now) ?? null }));

    const fingerprint = digest(input.key);

    if (WakeAction.guards.Enroll(input)) {
      const { policy } = input;

      if (
        policy.channels.some((name) => !channels.includes(name)) ||
        policy.senders.some((from) => !people.includes(person(from)) || !sender(client, from))
      )
        return conflict();

      if (current) {
        if (
          current.digest === fingerprint &&
          JSON.stringify(current.policy) === JSON.stringify(policy)
        )
          return state();

        return conflict();
      }

      const id = crypto.randomUUID();
      this.sql.exec(
        "INSERT INTO wake_policies VALUES(?,?,?,?,'pending','Awaiting approval',?)",
        client,
        id,
        fingerprint,
        JSON.stringify(policy),
        now,
      );
      this.audit(client, "wake proposed", client, now);

      return state();
    }

    if (!current || !timingSafeEqual(Buffer.from(fingerprint), Buffer.from(current.digest)))
      return refused();

    if (WakeAction.guards.Status(input)) return state();

    if (WakeAction.guards.Disable(input)) {
      this.disable(client, now);

      return state();
    }

    if (current.state === "pending") return refused();

    if (WakeAction.guards.Pause(input) || WakeAction.guards.Resume(input)) {
      this.transition(client, WakeAction.guards.Pause(input) ? "paused" : "on", now);

      return state();
    }

    if (current.state !== "on") return refused();

    if (WakeAction.guards.Reserve(input))
      return this.reserve(client, current.policy, now, people, input.eventId);

    const [record] = this.sql
      .exec(
        "SELECT * FROM wake_runs WHERE claimId=? AND client=? AND id=?",
        input.claimId,
        client,
        input.id,
      )
      .toArray();

    if (!record) return conflict();
    const row = decodeRun(record);

    if (
      row.state === "draft" &&
      row.draft &&
      WakeAction.guards.Finish(input) &&
      row.receipt === digest(JSON.stringify(input))
    )
      return Response.json(reply.Drafted.make({ draftId: row.draft }));

    if (row.state === "stopped" || row.state === "draft") return conflict();

    if (WakeAction.guards.Cancel(input)) {
      this.stop(row, now, input.reason);

      return Response.json(reply.Idle.make({ reason: input.reason }));
    }

    const saved = this.threads.read(input.id);
    const thread = saved && forAgent(saved, client, now);

    if (
      !thread ||
      thread.claim?.id !== row.claimId ||
      thread.claim.client !== client ||
      eligibility(thread, client, current.policy, now, people)
    ) {
      this.stop(row, now, "No longer eligible");

      return conflict();
    }

    // A foreground session or explicit read can take over while the responder is starting.
    const busy = this.busy(thread, row.client, now);

    if (busy) {
      this.stop(row, now, busy, true);

      return conflict();
    }

    if (WakeAction.guards.Begin(input)) {
      if (row.state !== "reserved") return conflict();
      const expires = now + current.policy.limits.seconds * 1000;
      this.sql.exec(
        "UPDATE wake_runs SET state='active',started=?,deadline=?,until=? WHERE claimId=?",
        now,
        expires,
        Math.min(expires, now + 10000),
        row.claimId,
      );
      this.threads.save({ ...thread, claim: { ...thread.claim, expires } });
      this.audit(client, "wake started", thread.id, now);
      this.note(client, "Running", now);

      return Response.json(reply.Live.make({ expires }));
    }

    if (row.state !== "active") return conflict();

    if (WakeAction.guards.Check(input)) {
      this.sql.exec(
        "UPDATE wake_runs SET until=? WHERE claimId=?",
        Math.min(row.deadline, now + 10000),
        row.claimId,
      );

      return Response.json(reply.Live.make({ expires: row.deadline }));
    }

    if (
      input.additionalSources.length + 1 > current.policy.sources ||
      this.sql.databaseSize >= limits.storage
    ) {
      this.stop(row, now, "Storage limit");

      return conflict();
    }

    const draftId = crypto.randomUUID();

    const draft = exchange(
      client,
      Operation.cases.Draft.make({
        id: input.id,
        claimId: input.claimId,
        requestId: draftId,
        body: input.body,
        source: input.source,
        additionalSources: input.additionalSources,
      }),
      thread,
      now,
      draftId,
    );

    if (draft instanceof AgentError || JSON.stringify(draft).length > 125000) {
      this.stop(row, now, "Storage limit");

      return conflict();
    }

    this.threads.save(draft);
    this.sql.exec(
      "UPDATE wake_runs SET state='draft',draft=?,receipt=?,until=? WHERE claimId=?",
      draftId,
      digest(JSON.stringify(input)),
      draft.claim?.expires ?? now,
      row.claimId,
    );
    this.note(client, "Draft awaiting review", now);
    this.audit(client, "wake drafted", thread.id, now);

    return Response.json(reply.Drafted.make({ draftId }));
  }
}
