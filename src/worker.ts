import { DurableObject } from "cloudflare:workers";
import { Option, Schema } from "effect";
import type { WebsiteEnv } from "../alchemy.run.ts";
import { Change, Thread } from "./inbox.ts";
import { sampleThreads } from "./sample.ts";

const decodeThread = Schema.decodeUnknownSync(Schema.fromJsonString(Thread));
const parseChange = Schema.decodeUnknownOption(Schema.fromJsonString(Change));

/** A single-user development workspace. SQLite serializes edits within this object. */
export class Workspace extends DurableObject {
  private readonly sql = this.ctx.storage.sql;

  constructor(ctx: DurableObjectState, env: WebsiteEnv) {
    super(ctx, env);
    ctx.storage.transactionSync(() => {
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, content TEXT NOT NULL)",
      );

      if (this.sql.exec("SELECT id FROM threads LIMIT 1").toArray().length === 0) {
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

    return Response.json(thread);
  }

  override async fetch(request: Request) {
    if (request.method === "GET") {
      const rows = this.sql.exec("SELECT content FROM threads ORDER BY rowid DESC");

      return Response.json(rows.toArray().map((row) => decodeThread(row.content)));
    }

    if (request.method !== "POST") return new Response(null, { status: 405 });

    if (request.headers.get("Content-Type") !== "application/json")
      return new Response(null, { status: 415 });
    const change = parseChange(await request.text());

    if (Option.isNone(change)) return new Response(null, { status: 400 });
    const time = Date.now();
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

    const [row] = this.sql.exec("SELECT content FROM threads WHERE id = ?", edit.id).toArray();

    if (!row) return new Response(null, { status: 404 });
    const thread = decodeThread(row.content);

    if (Change.guards.SetClosed(edit)) return this.save({ ...thread, closed: edit.closed });

    if (thread.closed) return new Response(null, { status: 409 });

    return this.save({
      ...thread,
      replies: [...thread.replies, { author, body: edit.body, time }],
    });
  }
}

export default {
  async fetch(request: Request, env: WebsiteEnv) {
    if (env.APP_STAGE !== "development" || new URL(request.url).pathname !== "/api/inbox") {
      return new Response(null, { status: 404 });
    }

    const spaces: DurableObjectNamespace = env.WORKSPACES;

    return spaces.getByName("demo").fetch(request);
  },
};
