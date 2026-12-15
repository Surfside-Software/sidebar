import { Schema } from "effect";
import { Address, Body, Channel, Citation, Id, Label } from "./inbox.ts";

const integer = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const minute = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));

const zone = Label.check(
  Schema.makeFilter((timeZone) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone });

      return true;
    } catch {
      return false;
    }
  }),
);

/** All actions that spend a budget require a time window, audience and source policy. */
export const Rules = Schema.Struct({
  senders: Schema.Array(Address).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(25),
    Schema.isUnique(),
  ),
  channels: Schema.Array(Channel).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(32),
    Schema.isUnique(),
  ),
  topics: Schema.Array(Label).check(Schema.isMaxLength(12), Schema.isUnique()),
  hours: Schema.Struct({
    zone,
    days: Schema.Array(integer(0, 6)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(7),
      Schema.isUnique(),
    ),
    start: minute,
    end: Schema.Union([minute, Schema.Literal("24:00")]),
  }).check(Schema.makeFilter(({ start, end }) => start !== end)),
  limits: Schema.Struct({
    concurrency: integer(1, 4),
    runsPerDay: integer(1, 100),
    seconds: integer(5, 240),
    perRunCents: integer(0, 10000),
    dailyCents: integer(0, 100000),
  }).check(Schema.makeFilter(({ perRunCents, dailyCents }) => perRunCents <= dailyCents)),
  lookbackHours: integer(1, 168),
});

export type Rules = typeof Rules.Type;

const Reason = Schema.Literals([
  "Awaiting approval",
  "Ready",
  "Paused",
  "Disabled",
  "No new direct questions",
  "Sender not allowed",
  "Channel not allowed",
  "Topic did not match",
  "Outside working hours",
  "Too old",
  "Active work session",
  "Already read",
  "Already claimed",
  "Already attempted",
  "No longer eligible",
  "Concurrency limit",
  "Daily run limit",
  "Daily spend limit",
  "Reserved",
  "Running",
  "Cancelled",
  "Timed out",
  "Interrupted",
  "Source unavailable",
  "Host cannot enforce policy",
  "No verifiable answer",
  "Host unavailable",
  "Draft awaiting review",
  "Draft approved",
  "Draft discarded",
  "Draft expired",
  "Access revoked",
  "Storage limit",
]);

export type WakeReason = typeof Reason.Type;

export const binding = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const PolicySummary = Schema.Struct({
  ...Rules.fields,
  engine: Schema.Literals(["acp", "t3"]),
  callback: Schema.optionalKey(Schema.Boolean),
  sources: integer(1, 4),
  fingerprint: binding,
});

export type PolicySummary = typeof PolicySummary.Type;

export const WakeStatus = Schema.Struct({
  id: Id,
  state: Schema.Literals(["pending", "on", "paused"]),
  policy: PolicySummary,
  reason: Reason,
  active: Schema.Int,
  runs: Schema.Int,
  cents: Schema.Int,
  updated: Schema.Int,
});

export type WakeStatus = typeof WakeStatus.Type;

/** MCP discovery and CLI diagnostics omit approval IDs, audience and research terms. */
export const WakeInfo = Schema.Struct({
  state: WakeStatus.fields.state,
  reason: Reason,
  active: Schema.Int,
  runs: Schema.Int,
  cents: Schema.Int,
  engine: PolicySummary.fields.engine,
  fingerprint: binding,
});

export function wakeInfo(status: WakeStatus) {
  const {
    state,
    reason,
    active,
    runs,
    cents,
    policy: { engine, fingerprint },
  } = status;

  return WakeInfo.make({ state, reason, active, runs, cents, engine, fingerprint });
}

export const WakeReview = Schema.Struct({
  agent: Address,
  policyId: Id,
  wake: Schema.Literals(["approve", "disable", "pause"]),
});

export type WakeReview = typeof WakeReview.Type;

const token = { key: binding };
const handle = { ...token, id: Id, claimId: Id };

export const WakeAction = Schema.TaggedUnion({
  Enroll: { ...token, policy: PolicySummary },
  Pause: token,
  Resume: token,
  Disable: token,
  Status: token,
  Reserve: { ...token, eventId: Schema.optionalKey(Id) },
  Begin: handle,
  Check: handle,
  Cancel: {
    ...handle,
    reason: Schema.Literals([
      "Cancelled",
      "Interrupted",
      "Source unavailable",
      "Host unavailable",
      "Host cannot enforce policy",
      "No verifiable answer",
      "Timed out",
    ]),
  },
  Finish: {
    ...handle,
    body: Body,
    source: Citation,
    additionalSources: Schema.Array(Citation).check(Schema.isMaxLength(3)),
  },
});

export type WakeAction = typeof WakeAction.Type;

export const WakeResult = Schema.TaggedUnion({
  State: { status: Schema.NullOr(WakeStatus) },
  Idle: { reason: Reason },
  Reserved: { id: Id, claimId: Id, body: Body, expires: Schema.Int },
  Live: { expires: Schema.Int },
  Drafted: { draftId: Id },
});

export type WakeResult = typeof WakeResult.Type;

/** Sunday is 0. An overnight interval belongs to the day on which it began. */
export function working(hours: Rules["hours"], time: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: hours.zone,
    hourCycle: "h23",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(time);

  const part = (key: string) => parts.find((entry) => entry.type === key)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday"));
  const clock = part("hour") + ":" + part("minute");
  const { start, end, days } = hours;

  if (start < end) return days.includes(day) && clock >= start && clock < end;

  return (days.includes(day) && clock >= start) || (days.includes((day + 6) % 7) && clock < end);
}
