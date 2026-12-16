import { createHmac } from "node:crypto";
import { Schema } from "effect";
import { party, person } from "./exchange.ts";
import { Address, Id, type Thread } from "./inbox.ts";
import { questionEvent, type EventOperation, type EventPage } from "./events.ts";

type Poll = Extract<EventOperation, { _tag: "Poll" }>;

const decodeRow = Schema.decodeUnknownSync(
  Schema.Struct({ seq: Schema.Int, id: Id, instant: Schema.Int }),
);

/** Keep occurrence order independent of edits to the thread's SQLite row. */
export class EventStore {
  private readonly sql: SqlStorage;
  private readonly secret: string;
  private readonly space: string;

  constructor(sql: SqlStorage, secret: string, space: string) {
    this.sql = sql;
    this.secret = secret;
    this.space = space;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS questions(seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, instant INTEGER NOT NULL)",
    );
    sql.exec("CREATE INDEX IF NOT EXISTS directed ON questions(target,seq)");
  }

  append(thread: Thread) {
    if (
      thread.update ||
      !Schema.is(Address)(thread.to) ||
      party(thread, thread.to) === party(thread, thread.question.author)
    )
      return;
    this.sql.exec(
      "INSERT OR IGNORE INTO questions(id,target,instant) VALUES(?,?,?)",
      thread.id,
      thread.to,
      thread.question.time,
    );
  }

  private cursor(client: string, id: string) {
    const mac = createHmac("sha256", this.secret)
      .update(JSON.stringify([questionEvent, this.space, client, id]))
      .digest("base64url");

    return id + "." + mac;
  }

  /** A cursor is scoped to the exact recipient and installation. A gap never widens access. */
  poll(client: string, input: Poll, now: number): EventPage {
    const owner = person(client);
    const { cursor, maxAgeMs } = input;
    const size = Math.min(input.maxEvents ?? 25, 50);
    let position = 0;
    let id = "-";
    let truncated = false;

    if (cursor !== null) {
      const [key] = cursor.split(".");

      if (!key || this.cursor(client, key) !== cursor) truncated = true;
      else if (key !== "-") {
        const [row] = this.sql
          .exec("SELECT seq FROM questions WHERE id=? AND target IN (?,?)", key, owner, client)
          .toArray();

        if (!row) truncated = true;
        else {
          position = Number(row.seq);
          id = key;
        }
      }
    }

    if (cursor === null || truncated || maxAgeMs !== undefined) {
      const before = cursor === null || truncated ? Number.MAX_SAFE_INTEGER : now - (maxAgeMs ?? 0);

      const [floor] = this.sql
        .exec(
          "SELECT seq,id,instant FROM questions WHERE target IN (?,?) AND seq>? AND instant<? ORDER BY seq DESC LIMIT 1",
          owner,
          client,
          position,
          before,
        )
        .toArray();

      if (floor) {
        const row = decodeRow(floor);
        position = row.seq;
        id = row.id;
        truncated = cursor !== null;
      }
    }

    const start = this.cursor(client, id);

    const rows = this.sql
      .exec(
        "SELECT seq,id,instant FROM questions WHERE target IN (?,?) AND seq>? ORDER BY seq LIMIT ?",
        owner,
        client,
        position,
        size + 1,
      )
      .toArray();

    const events = rows.slice(0, size).map((value) => {
      const row = decodeRow(value);

      return {
        name: questionEvent,
        eventId: row.id,
        timestamp: new Date(row.instant).toISOString(),
        data: { threadId: row.id },
        cursor: this.cursor(client, row.id),
      } as const;
    });

    return {
      start,
      events,
      truncated,
      hasMore: rows.length > size,
      cursor: events.at(-1)?.cursor ?? start,
      nextPollMs: 10000,
    };
  }
}
