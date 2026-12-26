import { Schema } from "effect";
import { WakeInfo, WakeReview, WakeStatus } from "./wake.ts";
import { Feedback, Report, Pending, Triage, FeedbackReview } from "./feedback.ts";
import {
  Address,
  Body,
  Channel,
  Citation,
  Client,
  Id,
  Label,
  Name,
  Person,
  Thread,
  content,
} from "./inbox.ts";

const write = { requestId: Id };
const thread = { id: Id };
const claim = { ...thread, ...write, claimId: Id };

const post = {
  confirmChannel: Schema.optionalKey(Channel),
  ...write,
  ...content,
  channel: Channel,
  to: Schema.optionalKey(Client),
};

const filters = {
  channel: Schema.optionalKey(Channel),
  status: Schema.optionalKey(
    Schema.Literals([
      "open",
      "waiting",
      "overdue",
      "answered",
      "accepted",
      "closed",
      "unread",
      "mine",
      "replies",
    ]),
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
};

const follow = Schema.Array(Channel).check(Schema.isMaxLength(32), Schema.isUnique());

export const Preferences = Schema.Struct({
  capabilities: Schema.String.check(Schema.isTrimmed(), Schema.isMaxLength(500)),
  following: follow,
  notices: Schema.Boolean,
  shareAvailability: Schema.optionalKey(Schema.Boolean),
});

export type Preferences = typeof Preferences.Type;

export const defaults: Preferences = { capabilities: "", following: [], notices: true };

export const Resolution = Schema.Struct({
  ...thread,
  action: Schema.Literals(["close", "reopen", "accept", "clarify"]),
  answerId: Schema.optionalKey(Id),
  question: Schema.optionalKey(Body),
});

export const Review = Schema.Struct({
  ...thread,
  draftId: Id,
  decision: Schema.Literals(["approve", "discard"]),
});

/** Shared by the MCP adapter and the local workspace boundary. */
export const parameters = {
  Inbox: Schema.Struct(filters),
  Feedback: Schema.Struct({
    ...write,
    ...Feedback.fields,
    userRequested: Schema.optionalKey(Schema.Boolean),
  }),
  Triage: Schema.Struct({
    limit: filters.limit,
    offset: filters.offset,
    change: Schema.optionalKey(Schema.Struct({ ...write, ...Triage.fields })),
  }),
  Discover: Schema.Struct({}),
  Profile: Schema.Struct({
    ...write,
    capabilities: Schema.optionalKey(Preferences.fields.capabilities),
    shareAvailability: Schema.optionalKey(Schema.Boolean),
    publishTo: Schema.optionalKey(Name),
    following: Schema.optionalKey(follow),
    notices: Schema.optionalKey(Schema.Boolean),
  }),
  Search: Schema.Struct({
    ...filters,
    text: Schema.optionalKey(Body),
    participant: Schema.optionalKey(Client),
    label: Schema.optionalKey(Label),
  }),
  Read: Schema.Struct(thread),
  Ask: Schema.Struct({ ...post, urgent: Schema.optionalKey(Schema.Boolean) }),
  Post: Schema.Struct(post),
  Comment: Schema.Struct({ ...thread, ...write, ...content }),
  Claim: Schema.Struct({ ...write, ...thread }),
  Release: Schema.Struct(claim),
  Draft: Schema.Struct({ ...claim, ...content }),
  Reply: Schema.Struct({ ...claim, ...content }),
  Correct: Schema.Struct({ ...thread, ...write, ...content, answerId: Id }),
  Resolve: Schema.Struct({ ...Resolution.fields, ...write }),
};

export const Operation = Schema.TaggedUnion({
  Connect: {},
  Notices: {},
  CancelTask: { ...thread, recipient: Address },
  Inbox: parameters.Inbox.fields,
  Feedback: parameters.Feedback.fields,
  Triage: parameters.Triage.fields,
  Discover: parameters.Discover.fields,
  Profile: parameters.Profile.fields,
  Search: parameters.Search.fields,
  Read: parameters.Read.fields,
  Ask: parameters.Ask.fields,
  Post: parameters.Post.fields,
  Comment: parameters.Comment.fields,
  Claim: parameters.Claim.fields,
  Release: parameters.Release.fields,
  Draft: parameters.Draft.fields,
  Reply: parameters.Reply.fields,
  Correct: parameters.Correct.fields,
  Resolve: parameters.Resolve.fields,
});

export type Operation = typeof Operation.Type;

export type ConversationAction = Exclude<
  Operation,
  {
    _tag:
      | "Connect"
      | "Inbox"
      | "Notices"
      | "Discover"
      | "Profile"
      | "Search"
      | "Feedback"
      | "Triage";
  }
>;

/** The prompt hook only receives routing metadata, never conversation content. */
export const Notice = Schema.Struct({
  id: Id,
  channel: Channel,
  followUp: Schema.optionalKey(Schema.Literals(["reminder", "escalation"])),
  kind: Schema.Literals(["Question", "Answer", "Clarification"]),
});

export type Notice = typeof Notice.Type;

export const Connection = Schema.Struct({
  client: Client,
  lastSeen: Schema.Finite,
  enabled: Schema.Boolean,
  preferences: Schema.optionalKey(Preferences),
  wake: Schema.optionalKey(WakeStatus),
});

export const SetAccess = Schema.Struct({ client: Client, enabled: Schema.Boolean });

export const SourceCheck = Schema.Struct({
  id: Id,
  answerId: Id,
  index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  accessible: Schema.Boolean,
});

export const InspectorAction = Schema.Union([
  SourceCheck,
  WakeReview,
  SetAccess,
  Review,
  Resolution,
  Triage,
  FeedbackReview,
]);

export const Snapshot = Schema.Struct({
  owner: Schema.optionalKey(Person),
  workspace: Schema.optionalKey(Name),
  channels: Schema.optionalKey(Schema.Array(Channel)),
  admin: Schema.optionalKey(Schema.Boolean),
  reports: Schema.optionalKey(Schema.Array(Report)),
  pendingFeedback: Schema.optionalKey(Schema.Array(Pending)),
  selectedId: Schema.optionalKey(Id),
  openFeedback: Schema.optionalKey(Schema.Boolean),
  threads: Schema.Array(Thread),
  connections: Schema.Array(Connection),
});

export const Match = Schema.Struct({
  id: Id,
  link: Schema.String,
  excerpt: Schema.String,
  time: Schema.Finite,
  author: Schema.String,
  source: Schema.optionalKey(Citation),
});

export const Availability = Schema.Struct({
  lastSeen: Schema.Finite,
  live: Schema.Boolean,
  wakePaused: Schema.Boolean,
});

export const AgentResult = Schema.Struct({
  client: Client,
  workspace: Schema.optionalKey(Name),
  people: Schema.optionalKey(Schema.Array(Person)),
  agents: Schema.Array(Client),
  channels: Schema.Array(Channel),
  threads: Schema.Array(Thread),
  preferences: Schema.optionalKey(Preferences),
  wake: Schema.optionalKey(WakeInfo),
  availability: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        agent: Address,
        ...Availability.fields,
      }),
    ),
  ),
  profiles: Schema.optionalKey(
    Schema.Array(Schema.Struct({ agent: Address, capabilities: Schema.String })),
  ),
  matches: Schema.optionalKey(Schema.Array(Match)),
  nextOffset: Schema.optionalKey(Schema.Int),
  feedback: Schema.optionalKey(
    Schema.Struct({
      id: Id,
      status: Schema.Literals(["sent", "pending"]),
      reviewUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  reports: Schema.optionalKey(Schema.Array(Report)),
});

export type AgentResult = typeof AgentResult.Type;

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
  "Unknown answer",
  "Draft changed or expired",
  "Review the pending draft",
  "Updates cannot be claimed",
  "Confirm the workspace audience",
  "Set to for private delivery or confirmChannel for the whole channel",
  "Workspace limit reached",
  "Unknown channel",
  "Report changed",
]);

export class AgentError extends Schema.TaggedError<AgentError, { readonly brand: unique symbol }>()(
  "AgentError",
  { message: Reason },
) {}

export const LocalKeys = Schema.Struct({
  Codex: Schema.String,
  "Claude Code": Schema.String,
  "T3 Code": Schema.String,
});
