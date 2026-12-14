import { Schema } from "effect";

/** The demo's channel list is fixed until workspace membership is available. */
export const channels = ["review", "engineering", "design", "general"] as const;
export const Channel = Schema.Literals(channels);

export const Body = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(2000),
);

export const clients = ["Codex", "Claude Code", "T3 Code"] as const;
export const LocalClient = Schema.Literals(clients);

export type LocalClient = typeof LocalClient.Type;

export const Address = Schema.String.check(
  Schema.isPattern(/^@[a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})?$/),
);

export const Client = Schema.Union([LocalClient, Address]);

export type Client = typeof Client.Type;

export const Citation = Schema.Struct({ title: Body, excerpt: Body });

const Message = Schema.Struct({
  author: Schema.String,
  body: Body,
  time: Schema.Finite,
  source: Schema.optionalKey(Citation),
});

/** Shared contract for the local inbox and its SQLite records. */
const Claim = Schema.Struct({
  client: Client,
  id: Schema.optionalKey(Schema.String),
  expires: Schema.Finite,
});

export const Thread = Schema.Struct({
  id: Schema.String,
  channel: Channel,
  question: Message,
  to: Schema.optionalKey(Client),
  claim: Schema.optionalKey(Claim),
  claims: Schema.optionalKey(Schema.Array(Claim)),
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        action: Schema.Literals([
          "Queued",
          "Notified",
          "Claimed",
          "Released",
          "Expired",
          "Retrieved",
        ]),
        actor: Schema.String,
        time: Schema.Finite,
        detail: Schema.String,
      }),
    ),
  ),
  replies: Schema.Array(Message),
  closed: Schema.Boolean,
  resolutions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        author: Schema.String,
        time: Schema.Finite,
        closed: Schema.Boolean,
      }),
    ),
  ),
});

export type Thread = typeof Thread.Type;

/** All mutations on the local demo workspace. */
export const Change = Schema.TaggedUnion({
  Ask: { channel: Channel, body: Body },
  Reply: { id: Schema.String, body: Body },
  SetClosed: { id: Schema.String, closed: Schema.Boolean },
});

export type Change = typeof Change.Type;
