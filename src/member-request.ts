import { Schema } from "effect";
import { Operation, Review, Resolution, SourceCheck } from "./agents.ts";
import { WorkspaceName } from "./directory.ts";
import { EventOperation } from "./events.ts";
import { FeedbackReview, Triage } from "./feedback.ts";
import { Address, Channel, Person } from "./inbox.ts";
import { WakeAction, WakeReview } from "./wake.ts";

const Context = Schema.Struct({
  space: WorkspaceName,
  address: Person,
  admin: Schema.Boolean,
  people: Schema.Array(Person),
  channels: Schema.Array(Channel),
  origin: Schema.String,
});

const MemberRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("remove"), owner: Person, target: Person }),
  Schema.Struct({
    kind: Schema.Literal("check"),
    owner: Person,
    clientId: Schema.String,
    address: Address,
  }),
  Schema.Struct({
    kind: Schema.Literal("grant"),
    owner: Address,
    clientId: Schema.String,
    address: Address,
  }),
  Schema.Struct({
    kind: Schema.Literal("browser"),
    owner: Address,
    revoke: Schema.optionalKey(Address),
    wake: Schema.optionalKey(WakeReview),
    review: Schema.optionalKey(Review),
    check: Schema.optionalKey(SourceCheck),
    resolve: Schema.optionalKey(Resolution),
    triage: Schema.optionalKey(Triage),
    feedback: Schema.optionalKey(FeedbackReview),
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    owner: Address,
    clientId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("presence"),
    owner: Address,
    clientId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("wake"),
    owner: Address,
    clientId: Schema.String,
    operation: WakeAction,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    owner: Address,
    clientId: Schema.String,
    operation: EventOperation,
  }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    owner: Address,
    clientId: Schema.String,
    operation: Operation,
    taskRecipient: Schema.optionalKey(Address),
  }),
]);

export type MemberContext = typeof Context.Type;

export type MemberRequest = typeof MemberRequest.Type;

export const parseMember = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ context: Context, input: MemberRequest })),
);
