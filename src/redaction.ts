import { createHash } from "node:crypto";
import { Schema } from "effect";
import { AgentResult } from "./agents.ts";
import { person } from "./exchange.ts";
import { content, type Citation, type Message, type Thread } from "./inbox.ts";
import type { Redaction } from "./operator.ts";

const placeholder = "[Removed by Sidebar]";

const Original = Schema.Struct({
  body: content.body,
  source: content.source,
  additionalSources: content.additionalSources,
});

const parseOriginal = Schema.decodeUnknownSync(Schema.fromJsonString(Original));
const parseResult = Schema.decodeUnknownSync(Schema.fromJsonString(AgentResult));

const mask = (source: typeof Citation.Type) => ({
  ...source,
  title: placeholder,
  excerpt: placeholder,
});

/** Retain exact retry matching without keeping the submitted text in the operation column. */
export const operationDigest = (operation: string) =>
  "sha256:" + createHash("sha256").update(operation).digest("hex");

/** Rewrite live content and all receipt snapshots in the same workspace transaction. */
export function redact(sql: SqlStorage, thread: Thread, input: typeof Redaction.Type, now: number) {
  const { action, message, reason } = input;

  const target = [thread.question, ...thread.replies, ...(thread.comments ?? [])].find(
    (item) => item.id === message,
  );

  if (!target) return new Response(null, { status: 404 });

  const [saved] = sql
    .exec("SELECT original FROM redactions WHERE thread=? AND message=?", thread.id, message)
    .toArray();

  if (action === "redact") {
    if (saved) return new Response(null, { status: 409 });
    const original = Schema.decodeSync(Original)(target);
    sql.exec(
      "INSERT INTO redactions VALUES (?,?,?,?,?,?)",
      thread.id,
      message,
      person(target.author),
      JSON.stringify(original),
      reason,
      now,
    );
  } else {
    if (!saved) return new Response(null, { status: 409 });
    sql.exec("DELETE FROM redactions WHERE thread=? AND message=?", thread.id, message);
  }

  const replacement = saved
    ? parseOriginal(saved.original)
    : {
        body: placeholder,
        ...(target.source && { source: mask(target.source) }),
        ...(target.additionalSources && { additionalSources: target.additionalSources.map(mask) }),
      };

  const change = (item: Message) => (item.id === message ? { ...item, ...replacement } : item);

  // An approved reply has the same ID as the draft in the author's earlier receipts.
  const claim = (slot: NonNullable<Thread["claim"]>) =>
    slot.draft ? { ...slot, draft: change(slot.draft) } : slot;

  const rewrite = (row: Thread): Thread =>
    row.id !== thread.id
      ? row
      : {
          ...row,
          question: change(row.question),
          replies: row.replies.map(change),
          ...(row.comments && { comments: row.comments.map(change) }),
          ...(row.claim && { claim: claim(row.claim) }),
          ...(row.claims && { claims: row.claims.map(claim) }),
        };

  sql.exec("UPDATE threads SET content=? WHERE id=?", JSON.stringify(rewrite(thread)), thread.id);

  for (const row of sql.exec<{ rowid: number; operation: string; response: string }>(
    "SELECT rowid,operation,response FROM receipts WHERE instr(response,?)",
    JSON.stringify(message),
  )) {
    const result = parseResult(row.response);

    if (!result.threads.some((item) => item.id === thread.id)) continue;
    const updated = { ...result, threads: result.threads.map(rewrite) };

    const key = row.operation.startsWith("sha256:")
      ? row.operation
      : operationDigest(row.operation);

    sql.exec(
      "UPDATE receipts SET operation=?,response=? WHERE rowid=?",
      key,
      JSON.stringify(updated),
      row.rowid,
    );
  }

  sql.exec(
    "INSERT INTO audit VALUES('operator',?,?,?)",
    action,
    thread.id + "/" + message + "/" + reason,
    now,
  );

  return new Response(null, { status: 204 });
}
