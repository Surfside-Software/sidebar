import { Schema } from "effect";
import { accountBlocked, Email } from "./directory.ts";
import type { EventStore } from "./event-store.ts";
import { Cursor, EventOperation } from "./events.ts";
import { Address, Id } from "./inbox.ts";
import { person } from "./exchange.ts";
import { allowedEndpoints, deliver, seal, unseal } from "./webhooks.ts";

const parse = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Id,
    client: Address,
    box: Schema.String,
    expires: Schema.Int,
    cursor: Cursor,
    generation: Id,
    last: Schema.NullOr(Schema.Int),
    error: Schema.NullOr(Schema.String),
    due: Schema.Int,
  }),
);

const decodeAttempt = Schema.decodeUnknownSync(
  Schema.Struct({
    message: Id,
    due: Schema.Int,
    tries: Schema.Int,
    done: Schema.Int,
  }),
);

type Subscription = ReturnType<typeof parse>;

type Update = Exclude<EventOperation, { _tag: "Poll" }>;

/** Durable, bounded Standard Webhooks outbox. A failed POST cannot advance the acknowledgement watermark. */
export class HookStore {
  private readonly sql: SqlStorage;
  private readonly secret: string;
  private readonly directory: D1Database;
  private readonly space: string;
  private readonly destinations: Set<string>;
  private readonly events: EventStore;

  constructor(
    sql: SqlStorage,
    events: EventStore,
    space: string,
    config: {
      PILOT_SECRET: string;
      SIDEBAR_WEBHOOK_URLS: string;
      SIDEBAR_ORIGIN: string;
      IDENTITY: D1Database;
    },
  ) {
    this.sql = sql;
    this.secret = config.PILOT_SECRET;
    this.directory = config.IDENTITY;
    this.space = space;
    this.events = events;
    this.destinations = allowedEndpoints(config.SIDEBAR_WEBHOOK_URLS, config.SIDEBAR_ORIGIN);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS subscriptions(id TEXT PRIMARY KEY, client TEXT, box TEXT, expires INTEGER, cursor TEXT, generation TEXT, last INTEGER, error TEXT, due INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS deliveries(sub TEXT REFERENCES subscriptions(id) ON DELETE CASCADE, event TEXT, message TEXT, tries INTEGER DEFAULT 0, due INTEGER DEFAULT 0, done INTEGER DEFAULT 0, PRIMARY KEY(sub,event))",
    );
  }

  next() {
    const [next] = this.sql
      .exec("SELECT MIN(MIN(expires,due)) AS time FROM subscriptions")
      .toArray();

    return Schema.is(Schema.Int)(next?.time) ? next.time : null;
  }

  notify(recipient: string, now: number) {
    this.sql.exec(
      "UPDATE subscriptions SET due=? WHERE client=? OR client LIKE ? ESCAPE '!'",
      now,
      recipient,
      recipient + "/%",
    );
  }

  revoke(client: string) {
    this.sql.exec("DELETE FROM subscriptions WHERE client=?", client);
  }

  update(client: string, change: Update, now: number) {
    const { id } = change;

    const [old] = this.sql
      .exec("SELECT * FROM subscriptions WHERE id=? AND client=? AND expires>?", id, client, now)
      .toArray();

    if (EventOperation.guards.Unsubscribe(change)) {
      this.sql.exec("DELETE FROM subscriptions WHERE id=? AND client=?", id, client);

      return old ? Response.json({ resultType: "complete" }) : new Response(null, { status: 404 });
    }

    if (!this.destinations.has(change.delivery.url)) return new Response(null, { status: 403 });

    if (
      !old &&
      this.sql
        .exec("SELECT 1 FROM subscriptions WHERE client=? AND expires>? LIMIT 8", client, now)
        .toArray().length >= 8
    )
      return new Response(null, { status: 429 });

    const { start, truncated } = this.events.poll(
      client,
      EventOperation.cases.Poll.make({
        cursor: change.cursor,
        maxEvents: 1,
        ...(change.maxAgeMs ? { maxAgeMs: change.maxAgeMs } : undefined),
      }),
      now,
    );

    const expires = now + Math.min(change.ttlMs ?? 3_600_000, 3_600_000);
    const prior = old && parse(old);
    const box = seal(this.secret, id, change.delivery);
    // Refresh the same subscription in place. Keep pending message IDs stable across a retry.
    this.sql.exec(
      "INSERT INTO subscriptions(id,client,box,expires,cursor,generation,due) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET box=excluded.box,expires=excluded.expires,cursor=excluded.cursor,generation=excluded.generation,due=excluded.due",
      id,
      client,
      box,
      expires,
      start,
      crypto.randomUUID(),
      now,
    );

    if (!prior || start !== prior.cursor) this.sql.exec("DELETE FROM deliveries WHERE sub=?", id);

    return Response.json({
      resultType: "complete",
      id,
      cursor: start,
      truncated,
      refreshBefore: new Date(expires).toISOString(),
      deliveryStatus: {
        active: !prior?.error,
        lastDeliveryAt: prior?.last ? new Date(prior.last).toISOString() : null,
        lastError: prior?.error ?? null,
      },
    });
  }

  private current(sub: Subscription) {
    return !!this.sql
      .exec(
        "SELECT 1 FROM subscriptions JOIN connections USING(client) WHERE id=? AND generation=? AND enabled=1 AND expires>?",
        sub.id,
        sub.generation,
        Date.now(),
      )
      .toArray().length;
  }

  private async authorized(sub: Subscription) {
    const [grant] = this.sql
      .exec("SELECT clientId FROM grants WHERE address=?", sub.client)
      .toArray();

    if (!grant) return false;

    // A subscription cannot outlive membership or a revoked OAuth registration.
    const email = await this.directory
      .prepare(
        "SELECT m.email FROM members m JOIN user u ON u.email=m.email JOIN oauthAccessToken a ON a.userId=u.id JOIN oauthClient c ON a.clientId=c.clientId WHERE m.space=? AND m.address=? AND m.state='active' AND a.clientId=? AND a.revoked IS NULL AND COALESCE(c.disabled,0)=0 AND (CASE WHEN typeof(a.expiresAt)='text' THEN unixepoch(a.expiresAt)*1000 ELSE a.expiresAt END)>? LIMIT 1",
      )
      .bind(this.space, person(sub.client), grant.clientId, Date.now())
      .first("email");

    return Schema.is(Email)(email) && !(await accountBlocked(this.directory, this.secret, email));
  }

  private async flush(sub: Subscription) {
    const delivery = unseal(this.secret, sub.id, sub.box);

    if (!this.destinations.has(delivery.url) || !(await this.authorized(sub))) {
      this.sql.exec(
        "DELETE FROM subscriptions WHERE id=? AND generation=?",
        sub.id,
        sub.generation,
      );

      return;
    }

    if (!this.current(sub)) return;

    const page = this.events.poll(
      sub.client,
      EventOperation.cases.Poll.make({ cursor: sub.cursor, maxEvents: 8 }),
      Date.now(),
    );

    if (page.truncated) {
      // A missing journal entry must be surfaced as a gap before delivery resumes.
      const error = await deliver(
        delivery,
        sub.id,
        "msg_gap_" + sub.generation,
        JSON.stringify({ type: "gap", cursor: page.start }),
      );

      if (this.current(sub))
        this.sql.exec(
          "UPDATE subscriptions SET cursor=?,due=?,error=? WHERE id=?",
          error ? sub.cursor : page.start,
          Date.now() + (error ? 10000 : 0),
          error,
          sub.id,
        );

      return;
    }

    // Leave a retry deadline even if the object is evicted between sending and acknowledgement.
    const fallback = Date.now() + 60000;
    this.sql.exec("UPDATE subscriptions SET due=? WHERE id=?", fallback, sub.id);
    let watermark = sub.cursor;
    let earliest = sub.expires;
    let failure: string | null = null;
    let blocked = false;

    for (const event of page.events) {
      if (!this.current(sub)) return;
      const { eventId, cursor } = event;
      this.sql.exec(
        "INSERT OR IGNORE INTO deliveries(sub,event,message) VALUES(?,?,?)",
        sub.id,
        eventId,
        "msg_" + crypto.randomUUID(),
      );

      const attempt = decodeAttempt(
        this.sql.exec("SELECT * FROM deliveries WHERE sub=? AND event=?", sub.id, eventId).one(),
      );

      let done = !!attempt.done;

      if (!done && attempt.due <= Date.now()) {
        const error = await deliver(
          delivery,
          sub.id,
          attempt.message,
          JSON.stringify({ ...event, cursor: blocked ? watermark : cursor }),
        );

        if (!this.current(sub)) return;

        if (error) {
          failure = error;
          const next = Date.now() + Math.min(300000, 1000 * 2 ** Math.min(attempt.tries, 9));
          earliest = Math.min(earliest, next);
          this.sql.exec(
            "UPDATE deliveries SET tries=tries+1,due=? WHERE sub=? AND event=?",
            next,
            sub.id,
            eventId,
          );
        } else {
          done = true;
          this.sql.exec("UPDATE deliveries SET done=1 WHERE sub=? AND event=?", sub.id, eventId);
          this.sql.exec("UPDATE subscriptions SET last=? WHERE id=?", Date.now(), sub.id);
        }
      } else if (!done) {
        failure = sub.error;
        earliest = Math.min(earliest, attempt.due);
      }

      if (!done) blocked = true;

      if (!blocked) {
        watermark = cursor;
        this.sql.exec("UPDATE subscriptions SET cursor=? WHERE id=?", cursor, sub.id);
        this.sql.exec("DELETE FROM deliveries WHERE sub=? AND event=?", sub.id, eventId);
      }
    }

    if (!blocked && page.hasMore) earliest = Date.now();
    this.sql.exec(
      "UPDATE subscriptions SET error=?,due=CASE WHEN due=? THEN ? ELSE MIN(due,?) END WHERE id=?",
      failure,
      fallback,
      earliest,
      earliest,
      sub.id,
    );
  }

  async alarm() {
    const now = Date.now();
    this.sql.exec("DELETE FROM subscriptions WHERE expires<=?", now);

    const due = this.sql
      .exec("SELECT * FROM subscriptions WHERE due<=? ORDER BY due LIMIT 3", now)
      .toArray();

    await Promise.all(
      due.map(async (row) => {
        const sub = parse(row);

        try {
          await this.flush(sub);
        } catch {
          this.sql.exec(
            "UPDATE subscriptions SET due=? WHERE id=? AND generation=?",
            Date.now() + 15000,
            sub.id,
            sub.generation,
          );
        }
      }),
    );
  }
}
