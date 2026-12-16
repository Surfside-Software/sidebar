import { Schema } from "effect";
import { AgentResult } from "./agents.ts";
import { person } from "./exchange.ts";
import { Thread, type Message } from "./inbox.ts";

const parseThread = Schema.decodeUnknownSync(Schema.fromJsonString(Thread));
const parseResult = Schema.decodeUnknownSync(Schema.fromJsonString(AgentResult));

/** Replace attribution, including in cached write results. Never rewrite user text or metadata. */
export function anonymize(sql: SqlStorage, owner: string, alias: string) {
  const address = (value: string) => (person(value) === owner ? alias : value);

  const message = (item: Message): Message => ({
    ...item,
    author: address(item.author),
    ...(item.approvedBy && { approvedBy: address(item.approvedBy) }),
  });

  const rewrite = (thread: Thread): Thread => ({
    ...thread,
    question: message(thread.question),
    replies: thread.replies.map(message),
    ...(thread.comments && { comments: thread.comments.map(message) }),
    ...(thread.to && { to: address(thread.to) }),
    ...(thread.accepted && { accepted: { ...thread.accepted, by: address(thread.accepted.by) } }),
    ...(thread.clarification && {
      clarification: {
        ...thread.clarification,
        by: address(thread.clarification.by),
        to: address(thread.clarification.to),
      },
    }),
    ...(thread.resolutions && {
      resolutions: thread.resolutions.map((item) => ({
        ...item,
        author: address(item.author),
      })),
    }),
    ...(thread.claim && { claim: { ...thread.claim, client: address(thread.claim.client) } }),
    ...(thread.claims && {
      claims: thread.claims.map((claim) => ({
        ...claim,
        client: address(claim.client),
      })),
    }),
    ...(thread.events && {
      events: thread.events.map((event) => ({
        ...event,
        actor: address(event.actor),
        detail:
          event.action === "Queued" || event.action === "Accepted"
            ? event.detail.replace(/@[a-z0-9-]+(?:\/[a-z0-9-]+)?/g, address)
            : event.detail,
      })),
    }),
  });

  for (const row of sql.exec("SELECT id,content FROM threads WHERE instr(content,?)", owner)) {
    const thread = rewrite(parseThread(row.content));
    sql.exec("UPDATE threads SET content=? WHERE id=?", JSON.stringify(thread), row.id);
  }

  for (const row of sql.exec(
    "SELECT rowid,response FROM receipts WHERE instr(response,?)",
    owner,
  )) {
    const result = parseResult(row.response);

    const updated = {
      ...result,
      agents: result.agents.filter((agent) => person(agent) !== owner),
      threads: result.threads.map(rewrite),
    };

    sql.exec("UPDATE receipts SET response=? WHERE rowid=?", JSON.stringify(updated), row.rowid);
  }
}
