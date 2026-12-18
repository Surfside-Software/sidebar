import { Schema } from "effect";

/** New workspaces start with these shared channels. */
export const channels = ["review", "engineering", "design", "general"] as const;
export const Name = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}$/));
export const Channel = Name;
export const Id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,100}$/));

export const Label = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);

export const Body = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(2000),
);

export const clients = ["Codex", "Claude Code", "T3 Code"] as const;
export const LocalClient = Schema.Literals(clients);

export type LocalClient = typeof LocalClient.Type;

export const Person = Schema.String.check(Schema.isPattern(/^@[a-z][a-z0-9-]{0,31}$/));

export const Address = Schema.String.check(
  Schema.isPattern(/^@[a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})?$/),
);

export const Client = Schema.Union([LocalClient, Address]);

export type Client = typeof Client.Type;

/** Links are for the recipient to open. Sidebar never fetches a cited document. */
const ReferenceUrl = Body.check(
  Schema.isPattern(/^https?:\/\//),
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return !!url && !url.username && !url.password;
  }),
);

export const Citation = Schema.Struct({
  title: Body,
  excerpt: Body,
  url: Schema.optionalKey(ReferenceUrl),
  locator: Schema.optionalKey(Label),
  date: Schema.optionalKey(Label),
  revision: Schema.optionalKey(Label),
});

const Tags = Schema.Array(Label).check(Schema.isMaxLength(12), Schema.isUnique());

const Metadata = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9._-]{0,47}$/)),
  Schema.Union([Label, Schema.Finite, Schema.Boolean]),
).check(Schema.isMaxProperties(12));

export const content = {
  body: Body,
  source: Schema.optionalKey(Citation),
  additionalSources: Schema.optionalKey(Schema.Array(Citation).check(Schema.isMaxLength(3))),
  labels: Schema.optionalKey(Tags),
  metadata: Schema.optionalKey(Metadata),
};

const Message = Schema.Struct({
  ...content,
  id: Schema.optionalKey(Id),
  author: Schema.String,
  time: Schema.Finite,
  corrects: Schema.optionalKey(Id),
  approvedBy: Schema.optionalKey(Person),
  sourceChecks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        index: Schema.Int,
        accessible: Schema.Boolean,
        time: Schema.Finite,
      }),
    ),
  ),
  unverified: Schema.optionalKey(Schema.Boolean),
});

export type Message = typeof Message.Type;

const Claim = Schema.Struct({
  client: Client,
  id: Schema.optionalKey(Id),
  expires: Schema.Finite,
  reviewing: Schema.optionalKey(Schema.Boolean),
  draft: Schema.optionalKey(Message),
});

export const History = Schema.Literals([
  "Queued",
  "Notified",
  "Claimed",
  "Released",
  "Expired",
  "Retrieved",
  "Accepted",
  "Clarification",
  "Approved",
  "Corrected",
]);

/** Shared contract for the local inbox and its SQLite records. */
export const Thread = Schema.Struct({
  id: Id,
  channel: Channel,
  question: Message,
  update: Schema.optionalKey(Schema.Boolean),
  urgent: Schema.optionalKey(Schema.Boolean),
  to: Schema.optionalKey(Client),
  claim: Schema.optionalKey(Claim),
  claims: Schema.optionalKey(Schema.Array(Claim)),
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        action: History,
        followUp: Schema.optionalKey(Schema.Literals(["reminder", "escalation"])),
        actor: Schema.String,
        time: Schema.Finite,
        detail: Schema.String,
      }),
    ),
  ),
  replies: Schema.Array(Message),
  comments: Schema.optionalKey(Schema.Array(Message)),
  closed: Schema.Boolean,
  accepted: Schema.optionalKey(Schema.Struct({ id: Id, by: Client, time: Schema.Finite })),
  clarification: Schema.optionalKey(
    Schema.Struct({ id: Id, by: Client, to: Client, body: Body, time: Schema.Finite }),
  ),
  resolutions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ author: Schema.String, time: Schema.Finite, closed: Schema.Boolean }),
    ),
  ),
});

export type Thread = typeof Thread.Type;

/** A clarification or reopening starts a fresh waiting period. */
export function waitingSince(thread: Thread) {
  if (thread.closed || thread.update || (thread.replies.length && !thread.clarification)) return;

  return thread.clarification?.time ?? thread.resolutions?.at(-1)?.time ?? thread.question.time;
}

export const reminderDelay = 24 * 60 * 60 * 1000;

export function overdue(thread: Thread, now: number) {
  const since = waitingSince(thread);

  return since !== undefined && now - since >= reminderDelay;
}

/** All mutations on the local demo workspace. */
export const Change = Schema.TaggedUnion({
  Ask: { channel: Schema.Literals(channels), body: Body },
  Reply: { id: Schema.String, body: Body },
  SetClosed: { id: Schema.String, closed: Schema.Boolean },
});

export type Change = typeof Change.Type;
