import { Schema } from "effect";
import { Address, Channel, Id, Name, Person, Thread } from "./inbox.ts";
import { binding, PolicySummary, Rules, WakeStatus } from "./wake.ts";

/** Sanitized wake summary for the read-only viewer. Omits approval IDs, audience and research terms. */
export const WakeView = Schema.Struct({
  state: WakeStatus.fields.state,
  reason: WakeStatus.fields.reason,
  active: Schema.Int,
  runs: Schema.Int,
  cents: Schema.Int,
  updated: Schema.Int,
  engine: PolicySummary.fields.engine,
  fingerprint: binding,
  sources: PolicySummary.fields.sources,
  callback: Schema.optionalKey(Schema.Boolean),
  limits: Rules.fields.limits,
  hours: Rules.fields.hours,
  lookbackHours: Rules.fields.lookbackHours,
});

export type WakeView = typeof WakeView.Type;

export function wakeView(status: WakeStatus): WakeView {
  const { state, reason, active, runs, cents, updated, policy } = status;

  return WakeView.make({
    state,
    reason,
    active,
    runs,
    cents,
    updated,
    engine: policy.engine,
    fingerprint: policy.fingerprint,
    sources: policy.sources,
    ...(policy.callback ? { callback: true } : undefined),
    limits: policy.limits,
    hours: policy.hours,
    lookbackHours: policy.lookbackHours,
  });
}

export const OwnAgentView = Schema.Struct({
  client: Address,
  enabled: Schema.Boolean,
  lastSeen: Schema.Finite,
  live: Schema.Boolean,
  notices: Schema.Boolean,
  following: Schema.optionalKey(Schema.Array(Channel)),
  capabilities: Schema.String,
  wake: Schema.optionalKey(WakeView),
});

export type OwnAgentView = typeof OwnAgentView.Type;

export const DirectoryAgentView = Schema.Struct({
  availability: Schema.optionalKey(
    Schema.Struct({ lastSeen: Schema.Finite, live: Schema.Boolean, wakePaused: Schema.Boolean }),
  ),
  client: Address,
  capabilities: Schema.String,
});

export type DirectoryAgentView = typeof DirectoryAgentView.Type;

export const WakeRunView = Schema.Struct({
  threadId: Id,
  client: Address,
  state: Schema.Literals(["reserved", "active", "stopped", "draft"]),
  started: Schema.NullOr(Schema.Int),
  until: Schema.Int,
  cents: Schema.Int,
});

export type WakeRunView = typeof WakeRunView.Type;

const WakeAuditAction = Schema.Union([
  WakeStatus.fields.reason,
  Schema.Literals([
    "wake proposed",
    "wake on",
    "wake paused",
    "wake disabled",
    "wake claimed",
    "wake started",
    "wake drafted",
  ]),
]);

export const WakeActivityView = Schema.Struct({
  actor: Address,
  action: WakeAuditAction,
  target: Schema.String,
  time: Schema.Finite,
});

export type WakeActivityView = typeof WakeActivityView.Type;

/** Read-only workspace view for one authorized agent grant. Never exposes other people's private state. */
export const ViewerSnapshot = Schema.Struct({
  serverTime: Schema.Finite,
  workspace: Name,
  owner: Person,
  client: Address,
  channels: Schema.Array(Channel),
  people: Schema.Array(Person),
  threads: Schema.Array(Thread),
  unread: Schema.Array(Id),
  ownAgents: Schema.Array(OwnAgentView),
  directory: Schema.Array(DirectoryAgentView),
  wakeRuns: Schema.Array(WakeRunView),
  wakeActivity: Schema.Array(WakeActivityView),
});

export type ViewerSnapshot = typeof ViewerSnapshot.Type;
