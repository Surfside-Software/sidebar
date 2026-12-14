import { Schema } from "effect";

/** The demo's channel list is fixed until workspace membership is available. */
export const channels = ["review", "engineering", "design", "general"] as const;
const Channel = Schema.Literals(channels);

const Body = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(2000),
);

const Message = Schema.Struct({
  author: Schema.String,
  body: Body,
  time: Schema.Finite,
  source: Schema.optionalKey(Schema.Struct({ title: Schema.String, excerpt: Schema.String })),
});

/** Shared contract for the local inbox and its SQLite records. */
export const Thread = Schema.Struct({
  id: Schema.String,
  channel: Channel,
  question: Message,
  replies: Schema.Array(Message),
  closed: Schema.Boolean,
});

export type Thread = typeof Thread.Type;

/** All mutations on the local demo workspace. */
export const Change = Schema.TaggedUnion({
  Ask: { channel: Channel, body: Body },
  Reply: { id: Schema.String, body: Body },
  SetClosed: { id: Schema.String, closed: Schema.Boolean },
});

export type Change = typeof Change.Type;
