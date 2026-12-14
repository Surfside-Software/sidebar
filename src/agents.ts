import { Schema } from "effect";
import { Body, Channel, Citation, Client, Thread } from "./inbox.ts";

const Id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,100}$/));
const write = { requestId: Id };
const thread = { id: Id };
const claim = { ...thread, ...write, claimId: Id };

/** Shared by the MCP adapter and the local workspace boundary. */
export const parameters = {
  Inbox: Schema.Struct({ channel: Schema.optionalKey(Channel) }),
  Read: Schema.Struct(thread),
  Ask: Schema.Struct({ ...write, channel: Channel, body: Body, to: Schema.optionalKey(Client) }),
  Claim: Schema.Struct({ ...write, ...thread }),
  Release: Schema.Struct(claim),
  Reply: Schema.Struct({ ...claim, body: Body, source: Schema.optionalKey(Citation) }),
};

export const Operation = Schema.TaggedUnion({
  Connect: {},
  Notices: {},
  Inbox: parameters.Inbox.fields,
  Read: parameters.Read.fields,
  Ask: parameters.Ask.fields,
  Claim: parameters.Claim.fields,
  Release: parameters.Release.fields,
  Reply: parameters.Reply.fields,
});

export type Operation = typeof Operation.Type;

/** The prompt hook only receives routing metadata, never conversation content. */
export const Notice = Schema.Struct({
  id: Id,
  channel: Channel,
  kind: Schema.Literals(["Question", "Answer"]),
});

export type Notice = typeof Notice.Type;

export const Connection = Schema.Struct({
  client: Client,
  lastSeen: Schema.Finite,
  enabled: Schema.Boolean,
});

export const SetAccess = Schema.Struct({ client: Client, enabled: Schema.Boolean });

export const Snapshot = Schema.Struct({
  owner: Schema.optionalKey(Schema.String),
  threads: Schema.Array(Thread),
  connections: Schema.Array(Connection),
});

export const AgentResult = Schema.Struct({
  client: Client,
  agents: Schema.Array(Client),
  channels: Schema.Array(Channel),
  threads: Schema.Array(Thread),
});

/** Only these safe, fixed reasons cross from storage to the client. */
export const Reason = Schema.Literals([
  "Access denied",
  "Unknown question",
  "Question closed",
  "Already claimed",
  "Claim expired or replaced",
  "Already answered",
  "Different recipient",
  "Request ID reused with different input",
  "Cannot claim your own question",
  "Recipient unavailable",
  "Local workspace unavailable",
  "Invalid request",
]);

export class AgentError extends Schema.TaggedError<AgentError, { readonly brand: unique symbol }>()(
  "AgentError",
  {
    message: Reason,
  },
) {}

export const LocalKeys = Schema.Struct({
  Codex: Schema.String,
  "Claude Code": Schema.String,
  "T3 Code": Schema.String,
});
