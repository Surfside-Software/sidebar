import { Schema } from "effect";
import type { Operation } from "./agents.ts";
import { party, person, visibleTo } from "./exchange.ts";
import { Id, Thread, type Client } from "./inbox.ts";
import { isSample } from "./sample.ts";

const decodeThread = Schema.decodeUnknownSync(Schema.fromJsonString(Thread));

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

/** Thread content and per-party read positions in the workspace transaction. */
export class ThreadStore {
  private readonly sql: SqlStorage;
  private decoded = new Map<string, Thread>();

  constructor(sql: SqlStorage) {
    this.sql = sql;
  }

  save(thread: Thread, content = JSON.stringify(thread)) {
    this.sql.exec("INSERT OR REPLACE INTO threads VALUES (?, ?)", thread.id, content);
  }

  /** Stop SQLite and schema decoding as soon as the caller has its page. */
  *visibleRecords(client: Client, query: Extract<Operation, { _tag: "Inbox" | "Search" }>) {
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
  records() {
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

  read(id: string) {
    const [row] = this.sql.exec("SELECT content FROM threads WHERE id = ?", id).toArray();

    return row && decodeThread(row.content);
  }

  /** Read position and notice lease for whoever holds this client's role in the thread. */
  progress(thread: Thread, client: Client) {
    const [row] = this.sql
      .exec(
        "SELECT thread,seen,offered,retryAt,attempts FROM progress WHERE owner=? AND thread=?",
        party(thread, client),
        thread.id,
      )
      .toArray();

    return row && decodeProgress(row);
  }

  *visibleIds(client: Client, targets: ReadonlySet<string>) {
    if (!targets.size) return;

    for (const row of this.sql.exec(
      "SELECT content FROM threads WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify([...targets]),
    )) {
      const thread = decodeThread(row.content);

      if (!isSample(thread.id) && visibleTo(thread, client)) yield thread.id;
    }
  }
}
