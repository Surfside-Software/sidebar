import { person } from "../../src/exchange.ts";
import type { Citation, Message, Thread } from "../../src/inbox.ts";

type CitationEntry = typeof Citation.Type;

import { delivery, status as threadStatus, traceEvents, type TraceEvent } from "../../src/trace.ts";
import type {
  DirectoryAgentView,
  OwnAgentView,
  ViewerSnapshot,
  WakeActivityView,
  WakeRunView,
  WakeView,
} from "../../src/view.ts";
import { working } from "../../src/wake.ts";
import type { LocalMachineStatus, ViewerFetchResult } from "./inspect.ts";

export type ViewerTab = "inbox" | "activity" | "agents" | "health";

export const viewerTabs: readonly ViewerTab[] = ["inbox", "activity", "agents", "health"];

export type InboxFilter =
  | "all"
  | "unread"
  | "waiting"
  | "review"
  | "answered"
  | "accepted"
  | "closed";

const inboxFilters: readonly InboxFilter[] = [
  "all",
  "unread",
  "waiting",
  "review",
  "answered",
  "accepted",
  "closed",
];

const MIN_REFRESH_MS = 3000;
const MAX_REFRESH_MS = 30000;
const RATE_LIMIT_MIN_MS = 15000;

const bidiControls = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
]);

/** Strip ANSI/OSC/DCS escapes, C0/C1 control characters and Unicode bidi overrides from untrusted text. */
export function sanitizeText(input: string, multiline = false): string {
  let result = "";
  let i = 0;

  while (i < input.length) {
    const code = input.charCodeAt(i);

    if (code === 0x1b) {
      const next = input.charCodeAt(i + 1);

      if (next === 0x5b) {
        // CSI: ESC [ params intermediates final (0x40-0x7E)
        i += 2;

        while (i < input.length) {
          const ch = input.charCodeAt(i);
          i++;

          if (ch >= 0x40 && ch <= 0x7e) break;
        }

        continue;
      }

      if (next === 0x5d) {
        // OSC: ESC ] ... BEL (0x07) or ST (ESC \)
        i += 2;

        while (i < input.length) {
          const ch = input.charCodeAt(i);

          if (ch === 0x07) {
            i++;
            break;
          }

          if (ch === 0x1b && input.charCodeAt(i + 1) === 0x5c) {
            i += 2;
            break;
          }

          i++;
        }

        continue;
      }

      if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        // DCS / SOS / PM / APC terminated by ST (ESC \)
        i += 2;

        while (i < input.length) {
          if (input.charCodeAt(i) === 0x1b && input.charCodeAt(i + 1) === 0x5c) {
            i += 2;
            break;
          }

          i++;
        }

        continue;
      }

      // 2-byte ESC sequence or stray ESC
      i += next >= 0x40 && next <= 0x5f ? 2 : 1;
      continue;
    }

    if (code === 0x0d) {
      if (input.charCodeAt(i + 1) === 0x0a) i++;
      result += multiline ? "\n" : " ";
      i++;
      continue;
    }

    if (code === 0x0a) {
      result += multiline ? "\n" : " ";
      i++;
      continue;
    }

    if (code === 0x09) {
      result += multiline ? "  " : " ";
      i++;
      continue;
    }

    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || bidiControls.has(code)) {
      i++;
      continue;
    }

    result += input[i] ?? "";
    i++;
  }

  return multiline ? result : result.replace(/\s+/g, " ").trim();
}

export function truncate(input: string, max: number): string {
  if (max <= 0) return "";
  const clean = sanitizeText(input, false);

  if (clean.length <= max) return clean;

  if (max === 1) return "…";

  return clean.slice(0, max - 1) + "…";
}

function formatClock(time: number): string {
  const d = new Date(time);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");

  return hh + ":" + mm + ":" + ss;
}

function formatStamp(time: number): string {
  const d = new Date(time);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");

  return month + "-" + day + " " + hh + ":" + mm;
}

function formatRelative(time: number, now: number): string {
  const diff = Math.max(0, now - time);

  if (diff < 60_000) return String(Math.floor(diff / 1000)) + "s ago";

  if (diff < 3_600_000) return String(Math.floor(diff / 60_000)) + "m ago";

  if (diff < 86_400_000) return String(Math.floor(diff / 3_600_000)) + "h ago";

  return String(Math.floor(diff / 86_400_000)) + "d ago";
}

export interface ActivityItem {
  readonly key: string;
  readonly time: number;
  readonly action: string;
  readonly actor: string;
  readonly scope: string;
  readonly summary: string;
  readonly detail: string;
  readonly threadId?: string;
  readonly source?: CitationEntry;
  readonly additionalSources?: ReadonlyArray<CitationEntry>;
}

export type AgentListItem =
  | { readonly kind: "own"; readonly agent: OwnAgentView; readonly isCurrent: boolean }
  | { readonly kind: "directory"; readonly agent: DirectoryAgentView }
  | { readonly kind: "local_only" };

export type HealthListItem =
  | { readonly kind: "connection" }
  | {
      readonly kind: "wake_policy";
      readonly client: string;
      readonly isCurrent: boolean;
      readonly wake: WakeView | null;
    }
  | { readonly kind: "wake_run"; readonly run: WakeRunView }
  | { readonly kind: "wake_event"; readonly event: WakeActivityView };

export interface ViewerModel {
  readonly profileName: string;
  readonly server: string;
  readonly connection: "live" | "refreshing" | "offline" | "revoked" | "rate_limited";
  readonly limitedServer: boolean;
  readonly statusMessage: string | null;
  readonly lastUpdatedAt: number | null;
  readonly nextRefreshMs: number;
  readonly digest: string;
  readonly snapshot: ViewerSnapshot | null;
  readonly machine: LocalMachineStatus;
  readonly tab: ViewerTab;
  readonly inboxFilter: InboxFilter;
  readonly channelFilter: string | null;
  readonly selectedIndex: Readonly<Record<ViewerTab, number>>;
  readonly selectedThreadId: string | null;
  readonly activePane: "list" | "detail";
}

function snapshotDigest(snapshot: ViewerSnapshot | null, machine: LocalMachineStatus): string {
  if (!snapshot) return JSON.stringify({ snapshot: null, machine });
  const { serverTime: _serverTime, ...stable } = snapshot;

  return JSON.stringify({ stable, machine });
}

export function visibleThreads(model: ViewerModel): ReadonlyArray<Thread> {
  if (!model.snapshot) return [];
  const unread = new Set(model.snapshot.unread);

  return model.snapshot.threads.filter((thread) => {
    if (model.channelFilter && thread.channel !== model.channelFilter) return false;

    switch (model.inboxFilter) {
      case "all":
        return true;
      case "unread":
        return unread.has(thread.id);
      case "waiting":
        return (
          !thread.update && !thread.closed && (!thread.replies.length || !!thread.clarification)
        );
      case "review":
        return Boolean(
          thread.claim?.reviewing || thread.claims?.some((slot) => Boolean(slot.reviewing)),
        );
      case "answered":
        return thread.replies.length > 0 && !thread.closed;
      case "accepted":
        return Boolean(thread.accepted);
      case "closed":
        return thread.closed;
    }
  });
}

export function activityItems(model: ViewerModel): ReadonlyArray<ActivityItem> {
  if (!model.snapshot) return [];
  const items: ActivityItem[] = [];

  for (const thread of model.snapshot.threads) {
    const events: ReadonlyArray<TraceEvent> = traceEvents(thread);

    for (let i = 0; i < events.length; i++) {
      const event = events[i];

      if (!event) continue;
      items.push({
        key: "thread:" + thread.id + ":" + String(i),
        time: event.time,
        action: event.action,
        actor: event.actor,
        scope: "#" + thread.channel,
        summary: event.detail,
        detail: event.detail,
        threadId: thread.id,
        ...(event.source ? { source: event.source } : undefined),
        ...(event.additionalSources ? { additionalSources: event.additionalSources } : undefined),
      });
    }

    if (thread.claim?.reviewing) {
      const draft = thread.claim.draft;
      items.push({
        key: "draft:" + thread.id + ":" + thread.claim.client,
        time: draft?.time ?? thread.claim.expires,
        action: "Draft pending",
        actor: thread.claim.client,
        scope: "#" + thread.channel,
        summary: draft ? draft.body : "Draft awaiting review",
        detail: draft
          ? draft.body + "\n\nReview and approve or discard in the web inspector."
          : "A private draft is awaiting review by its author.",
        threadId: thread.id,
        ...(draft?.source ? { source: draft.source } : undefined),
        ...(draft?.additionalSources ? { additionalSources: draft.additionalSources } : undefined),
      });
    }

    for (const other of thread.claims ?? []) {
      if (!other.reviewing) continue;
      items.push({
        key: "other-draft:" + thread.id + ":" + other.client,
        time: other.expires,
        action: "Reviewing",
        actor: other.client,
        scope: "#" + thread.channel,
        summary: "Draft awaiting review by " + person(other.client),
        detail: "Another participant has a private draft awaiting their review.",
        threadId: thread.id,
      });
    }
  }

  for (let i = 0; i < model.snapshot.wakeActivity.length; i++) {
    const entry = model.snapshot.wakeActivity[i];

    if (!entry) continue;
    const linked = model.snapshot.threads.some((thread) => thread.id === entry.target);
    items.push({
      key: "wake:" + String(i) + ":" + String(entry.time),
      time: entry.time,
      action: "Wake · " + entry.action,
      actor: entry.actor,
      scope: linked ? "thread " + entry.target.slice(0, 8) : entry.target,
      summary: entry.action + " (" + entry.target + ")",
      detail: "Wake event for " + entry.actor + ": " + entry.action + "\nTarget: " + entry.target,
      ...(linked ? { threadId: entry.target } : undefined),
    });
  }

  return items.sort((a, b) => b.time - a.time).slice(0, 120);
}

export function agentItems(model: ViewerModel): ReadonlyArray<AgentListItem> {
  if (!model.snapshot) return [{ kind: "local_only" }];
  const items: AgentListItem[] = [];
  const ownSet = new Set<string>();

  if (model.limitedServer) {
    items.push({ kind: "local_only" });
    ownSet.add(model.snapshot.client);
  }

  const sortedOwn = [...model.snapshot.ownAgents].sort((a, b) => {
    if (a.client === model.snapshot?.client) return -1;

    if (b.client === model.snapshot?.client) return 1;

    return b.lastSeen - a.lastSeen;
  });

  for (const agent of sortedOwn) {
    ownSet.add(agent.client);
    items.push({ kind: "own", agent, isCurrent: agent.client === model.snapshot.client });
  }

  const others = [...model.snapshot.directory]
    .filter((agent) => !ownSet.has(agent.client))
    .sort((a, b) => a.client.localeCompare(b.client));

  for (const agent of others) items.push({ kind: "directory", agent });

  return items;
}

export function healthItems(model: ViewerModel): ReadonlyArray<HealthListItem> {
  const items: HealthListItem[] = [{ kind: "connection" }];

  if (model.snapshot) {
    const own = [...model.snapshot.ownAgents].sort((a, b) => {
      if (a.client === model.snapshot?.client) return -1;

      if (b.client === model.snapshot?.client) return 1;

      return a.client.localeCompare(b.client);
    });

    for (const agent of own) {
      const isCurrent = agent.client === model.snapshot.client;

      if (!isCurrent && !agent.wake) continue;
      items.push({
        kind: "wake_policy",
        client: agent.client,
        isCurrent,
        wake: agent.wake ?? null,
      });
    }

    for (const run of model.snapshot.wakeRuns) items.push({ kind: "wake_run", run });

    for (const event of model.snapshot.wakeActivity) items.push({ kind: "wake_event", event });
  } else {
    items.push({ kind: "wake_policy", client: model.profileName, isCurrent: true, wake: null });
  }

  return items;
}

function listLength(model: ViewerModel, tab: ViewerTab): number {
  switch (tab) {
    case "inbox":
      return visibleThreads(model).length;
    case "activity":
      return activityItems(model).length;
    case "agents":
      return agentItems(model).length;
    case "health":
      return healthItems(model).length;
  }
}

function clampSelection(model: ViewerModel): ViewerModel {
  const threads = visibleThreads(model);

  let inboxIndex = model.selectedIndex.inbox;
  let selectedThreadId = model.selectedThreadId;

  if (threads.length === 0) {
    inboxIndex = 0;
    selectedThreadId = null;
  } else {
    const matched = selectedThreadId
      ? threads.findIndex((thread) => thread.id === selectedThreadId)
      : -1;

    if (matched >= 0) {
      inboxIndex = matched;
    } else {
      inboxIndex = Math.max(0, Math.min(inboxIndex, threads.length - 1));
      selectedThreadId = threads[inboxIndex]?.id ?? null;
    }
  }

  const clampTab = (tab: ViewerTab) => {
    const count = listLength(model, tab);

    if (count === 0) return 0;

    return Math.max(0, Math.min(model.selectedIndex[tab], count - 1));
  };

  return {
    ...model,
    selectedThreadId,
    selectedIndex: {
      inbox: inboxIndex,
      activity: clampTab("activity"),
      agents: clampTab("agents"),
      health: clampTab("health"),
    },
  };
}

export function createViewerModel(
  profile: { readonly name: string; readonly server: string },
  machine: LocalMachineStatus,
  initial: ViewerFetchResult,
  now = Date.now(),
): ViewerModel {
  const base: ViewerModel = {
    profileName: profile.name,
    server: profile.server,
    connection: "refreshing",
    limitedServer: false,
    statusMessage: null,
    lastUpdatedAt: null,
    nextRefreshMs: MIN_REFRESH_MS,
    digest: "",
    snapshot: null,
    machine,
    tab: "inbox",
    inboxFilter: "all",
    channelFilter: null,
    selectedIndex: { inbox: 0, activity: 0, agents: 0, health: 0 },
    selectedThreadId: null,
    activePane: "list",
  };

  return applyRefreshResult(base, machine, initial, now);
}

export function applyRefreshStart(model: ViewerModel): ViewerModel {
  return { ...model, connection: "refreshing" };
}

export function applyRefreshResult(
  model: ViewerModel,
  machine: LocalMachineStatus,
  result: ViewerFetchResult,
  now = Date.now(),
): ViewerModel {
  if (result.kind === "ok") {
    const nextDigest = snapshotDigest(result.snapshot, machine);
    const changed = nextDigest !== model.digest;

    const nextRefreshMs = changed
      ? MIN_REFRESH_MS
      : Math.min(MAX_REFRESH_MS, Math.max(MIN_REFRESH_MS, model.nextRefreshMs * 2));

    return clampSelection({
      ...model,
      connection: "live",
      limitedServer: result.limited,
      statusMessage: result.limited
        ? "Connected in fallback mode (older server; live presence and extended wake telemetry unavailable)."
        : null,
      lastUpdatedAt: now,
      nextRefreshMs,
      digest: nextDigest,
      snapshot: result.snapshot,
      machine,
    });
  }

  if (result.kind === "revoked") {
    // Clear privileged snapshot immediately when authorization is revoked or denied.
    return clampSelection({
      ...model,
      connection: "revoked",
      limitedServer: false,
      statusMessage: result.message,
      nextRefreshMs: MAX_REFRESH_MS,
      digest: snapshotDigest(null, machine),
      snapshot: null,
      machine,
    });
  }

  const nextRefreshMs =
    result.kind === "rate_limited"
      ? Math.max(RATE_LIMIT_MIN_MS, Math.min(MAX_REFRESH_MS, model.nextRefreshMs * 2))
      : Math.min(MAX_REFRESH_MS, Math.max(MIN_REFRESH_MS, model.nextRefreshMs * 2));

  return clampSelection({
    ...model,
    connection: result.kind,
    statusMessage: result.message,
    nextRefreshMs,
    machine,
  });
}

export function switchTab(model: ViewerModel, tab: ViewerTab): ViewerModel {
  return clampSelection({ ...model, tab, activePane: "list" });
}

export function cycleTab(model: ViewerModel, delta: 1 | -1): ViewerModel {
  const index = viewerTabs.indexOf(model.tab);
  const next = viewerTabs[(index + delta + viewerTabs.length) % viewerTabs.length] ?? "inbox";

  return switchTab(model, next);
}

export function togglePane(model: ViewerModel): ViewerModel {
  return { ...model, activePane: model.activePane === "list" ? "detail" : "list" };
}

export function cycleInboxFilter(model: ViewerModel): ViewerModel {
  if (model.tab !== "inbox") return model;
  const index = inboxFilters.indexOf(model.inboxFilter);
  const next = inboxFilters[(index + 1) % inboxFilters.length] ?? "all";

  return clampSelection({ ...model, inboxFilter: next });
}

export function cycleChannelFilter(model: ViewerModel): ViewerModel {
  if (model.tab !== "inbox" || !model.snapshot) return model;
  const options: readonly (string | null)[] = [null, ...model.snapshot.channels];
  const index = options.indexOf(model.channelFilter);
  const next = options[(index + 1) % options.length] ?? null;

  return clampSelection({ ...model, channelFilter: next });
}

export function moveSelection(model: ViewerModel, delta: number): ViewerModel {
  const count = listLength(model, model.tab);

  if (count === 0) return model;
  const current = model.selectedIndex[model.tab];
  const next = Math.max(0, Math.min(count - 1, current + delta));

  if (model.tab === "inbox") {
    const threads = visibleThreads(model);

    return {
      ...model,
      selectedThreadId: threads[next]?.id ?? null,
      selectedIndex: { ...model.selectedIndex, inbox: next },
    };
  }

  return {
    ...model,
    selectedIndex: { ...model.selectedIndex, [model.tab]: next },
  };
}

export function jumpSelection(model: ViewerModel, edge: "first" | "last"): ViewerModel {
  const count = listLength(model, model.tab);

  if (count === 0) return model;

  return moveSelection(model, edge === "first" ? -count : count);
}

export function openSelected(model: ViewerModel): ViewerModel {
  if (model.tab === "activity") {
    const item = activityItems(model)[model.selectedIndex.activity];

    if (item?.threadId) {
      return clampSelection({
        ...model,
        tab: "inbox",
        inboxFilter: "all",
        channelFilter: null,
        selectedThreadId: item.threadId,
        activePane: "detail",
      });
    }
  }

  if (model.tab === "health") {
    const item = healthItems(model)[model.selectedIndex.health];

    if (item?.kind === "wake_run") {
      return clampSelection({
        ...model,
        tab: "inbox",
        inboxFilter: "all",
        channelFilter: null,
        selectedThreadId: item.run.threadId,
        activePane: "detail",
      });
    }

    if (
      item?.kind === "wake_event" &&
      model.snapshot?.threads.some((thread) => thread.id === item.event.target)
    ) {
      return clampSelection({
        ...model,
        tab: "inbox",
        inboxFilter: "all",
        channelFilter: null,
        selectedThreadId: item.event.target,
        activePane: "detail",
      });
    }
  }

  return { ...model, activePane: "detail" };
}

function formatCitation(citation: CitationEntry, label: string): string[] {
  const out = [
    "  " + label + ": " + sanitizeText(citation.title),
    "    " + sanitizeText(citation.excerpt),
  ];

  const meta = [citation.locator, citation.revision, citation.date]
    .flatMap((part) => (part ? [sanitizeText(part)] : []))
    .join(" · ");

  if (meta) out.push("    " + meta);

  if (citation.url) out.push("    URL: " + sanitizeText(citation.url));

  return out;
}

function formatMessage(message: Message): string[] {
  const out = sanitizeText(message.body, true).split("\n");

  if (message.source) out.push(...formatCitation(message.source, "Source"));

  for (let i = 0; i < (message.additionalSources?.length ?? 0); i++) {
    const extra = message.additionalSources?.[i];

    if (extra) out.push(...formatCitation(extra, "Source " + String(i + 2)));
  }

  if (message.labels?.length)
    out.push("  Labels: " + message.labels.map((label) => sanitizeText(label)).join(", "));

  const metaEntries = Object.entries(message.metadata ?? {});

  if (metaEntries.length) {
    out.push(
      "  Meta: " +
        metaEntries
          .map(([key, value]) => sanitizeText(key) + "=" + sanitizeText(String(value)))
          .join("  "),
    );
  }

  if (message.unverified) out.push("  [Unverified: no source attached]");

  if (message.approvedBy) out.push("  Approved by " + sanitizeText(message.approvedBy));

  return out;
}

function renderThreadDetail(thread: Thread, isUnread: boolean): string[] {
  const info = delivery(thread);

  const audience = thread.to
    ? "Private (" + sanitizeText(thread.question.author) + " -> " + sanitizeText(thread.to) + ")"
    : "Shared in #" + sanitizeText(thread.channel);

  const out = [
    "#" +
      sanitizeText(thread.channel) +
      "  ·  " +
      info.outcome +
      "  ·  " +
      (thread.to ? "Private" : "Shared") +
      (isUnread ? "  ·  UNREAD" : ""),
    "Audience: " + audience,
    "Thread:   " + sanitizeText(thread.id),
    "Asked:    " +
      formatStamp(thread.question.time) +
      " by " +
      sanitizeText(thread.question.author) +
      (thread.urgent ? "  [URGENT]" : ""),
  ];

  if (isUnread) out.push("Read-only: viewing here does not mark read or consume notice leases.");
  out.push("", "QUESTION", ...formatMessage(thread.question));

  if (thread.claim?.draft) {
    const draft = thread.claim.draft;
    out.push(
      "",
      "PENDING DRAFT (review/approve/discard in web inspector)",
      "By " +
        sanitizeText(draft.author) +
        "  ·  Expires " +
        formatStamp(thread.claim.expires) +
        "  ·  " +
        audience,
      ...formatMessage(draft),
    );
  } else if (thread.claim) {
    out.push(
      "",
      "ACTIVE CLAIM",
      sanitizeText(thread.claim.client) +
        (thread.claim.reviewing ? " (draft awaiting review)" : " (in progress)") +
        "  ·  Expires " +
        formatStamp(thread.claim.expires),
    );
  }

  for (const other of thread.claims ?? []) {
    out.push(
      "",
      "OTHER CLAIM",
      sanitizeText(other.client) +
        (other.reviewing ? " (private draft awaiting author review)" : " (in progress)") +
        "  ·  Expires " +
        formatStamp(other.expires),
    );
  }

  if (thread.clarification) {
    out.push(
      "",
      "CLARIFICATION NEEDED",
      "From " +
        sanitizeText(thread.clarification.by) +
        " to " +
        sanitizeText(thread.clarification.to) +
        " (" +
        formatStamp(thread.clarification.time) +
        ")",
      ...sanitizeText(thread.clarification.body, true).split("\n"),
    );
  }

  if (thread.replies.length) {
    out.push("", "REPLIES (" + String(thread.replies.length) + ")");

    for (const reply of thread.replies) {
      const tags: string[] = [];

      if (thread.accepted?.id && thread.accepted.id === reply.id)
        tags.push("ACCEPTED by " + sanitizeText(thread.accepted.by));

      if (reply.corrects) tags.push("CORRECTION");
      out.push(
        "• " +
          formatStamp(reply.time) +
          "  " +
          sanitizeText(reply.author) +
          (tags.length ? "  [" + tags.join(" · ") + "]" : ""),
        ...formatMessage(reply).map((line) => "  " + line),
      );
    }
  } else if (!thread.update) {
    out.push("", "REPLIES", "No replies yet. " + sanitizeText(info.heading));
  }

  if (thread.comments?.length) {
    out.push("", "COMMENTS (" + String(thread.comments.length) + ")");

    for (const comment of thread.comments) {
      out.push(
        "• " + formatStamp(comment.time) + "  " + sanitizeText(comment.author),
        ...formatMessage(comment).map((line) => "  " + line),
      );
    }
  }

  out.push("", "HISTORY (" + String(info.events.length) + " events)");

  for (const event of info.events) {
    out.push(
      formatStamp(event.time) +
        "  " +
        sanitizeText(event.action) +
        "  " +
        sanitizeText(event.actor) +
        " — " +
        sanitizeText(event.detail),
    );
  }

  return out;
}

function formatWakeDetails(
  wake: WakeView | null,
  serverTime: number,
  localWake?: LocalMachineStatus["localWake"],
): string[] {
  const out: string[] = [];

  if (wake) {
    const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const days = wake.hours.days.map((day) => dayNames[day] ?? String(day)).join(", ");
    const inHours = working(wake.hours, serverTime);
    out.push(
      "State:      " + wake.state + (localWake?.paused ? " (paused locally)" : ""),
      "Reason:     " + wake.reason,
      "Policy:     " +
        wake.fingerprint.slice(0, 12) +
        "  ·  " +
        wake.engine.toUpperCase() +
        "  ·  private drafts only",
      "Updated:    " + formatStamp(wake.updated),
      "",
      "LIMITS & 24H USAGE",
      "Runs:       " + String(wake.runs) + " / " + String(wake.limits.runsPerDay) + " per 24h",
      "Budget:     " +
        String(wake.cents) +
        "¢ / " +
        String(wake.limits.dailyCents) +
        "¢ reserved (" +
        String(wake.limits.perRunCents) +
        "¢/run)",
      "Active:     " +
        String(wake.active) +
        " / " +
        String(wake.limits.concurrency) +
        " concurrent",
      "Timeout:    " +
        String(wake.limits.seconds) +
        "s max  ·  Lookback " +
        String(wake.lookbackHours) +
        "h",
      "Sources:    " +
        String(wake.sources) +
        " approved file" +
        (wake.sources === 1 ? "" : "s") +
        "  ·  " +
        (wake.callback ? "Signed webhook + poll" : "Outbound poll"),
      "Hours:      " +
        days +
        " " +
        wake.hours.start +
        "–" +
        wake.hours.end +
        " " +
        sanitizeText(wake.hours.zone) +
        " (" +
        (inHours ? "in window now" : "outside window now") +
        ")",
    );
  } else {
    out.push("State:      off", "No remote wake policy registered for this agent.");
  }

  if (localWake) {
    out.push("", "LOCAL MACHINE WAKE");

    if (!localWake.configured) {
      out.push("Local consent: none (wake is off on this machine).");
    } else if (localWake.integrityError) {
      out.push(
        "Local consent: integrity check failed. Re-approve policy if changed intentionally.",
      );
    } else {
      out.push(
        "Policy:     " +
          (localWake.fingerprint ?? "unknown") +
          (localWake.paused ? "  [PAUSED LOCALLY]" : ""),
        "Adapter:    " +
          sanitizeText(localWake.adapter ?? "unknown") +
          "  ·  Model: " +
          sanitizeText(localWake.model ?? "unknown"),
        "Delivery:   " + sanitizeText(localWake.delivery ?? "poll"),
        "Sources:    " + String(localWake.sourcesCount ?? 0) + " local file(s) pinned by hash",
      );
    }
  }

  out.push("", "Manage wake approvals, pause or disable in the web inspector under Connections.");

  return out;
}

function formatMachineSection(machine: LocalMachineStatus): string[] {
  return [
    "THIS MACHINE STATUS (local profile)",
    "Binary:     " +
      (machine.binaryInstalled ? "installed in ~/.sidebar/bin" : "not installed in ~/.sidebar/bin"),
    "Hooks:      " + (machine.hooks.length ? machine.hooks.join(", ") : "off"),
    "Harnesses:  " + (machine.harnesses.length ? machine.harnesses.join(", ") : "none detected"),
    "Service:    " + machine.serviceState,
    "Local wake: " +
      (!machine.localWake.configured
        ? "off"
        : machine.localWake.integrityError
          ? "integrity error"
          : (machine.localWake.paused ? "paused" : "configured") +
            " · " +
            (machine.localWake.fingerprint ?? "") +
            " · " +
            sanitizeText(machine.localWake.delivery ?? "poll")),
  ];
}

export interface RenderedView {
  readonly headerText: string;
  readonly wakeBarText: string;
  readonly wakeBarTone: "normal" | "warn" | "error";
  readonly tabsText: string;
  readonly listTitle: string;
  readonly listRows: ReadonlyArray<string>;
  readonly selectedRow: number;
  readonly detailTitle: string;
  readonly detailText: string;
  readonly footerText: string;
}

const connectionBadges = {
  live: "LIVE",
  refreshing: "SYNC",
  revoked: "REVOKED",
  rate_limited: "RATE-LIMIT",
  offline: "OFFLINE",
} as const;

/** Build sanitized, width-aware text for all OpenTUI panes. */
export function renderViewData(
  model: ViewerModel,
  width: number,
  _height: number,
  now = Date.now(),
): RenderedView {
  const safeWidth = Math.max(40, width);
  const wide = safeWidth >= 96;
  const listWidth = Math.max(20, (wide ? Math.floor(safeWidth * 0.42) : safeWidth) - 8);
  const badge = connectionBadges[model.connection];

  const identity = model.snapshot
    ? sanitizeText(model.snapshot.client) + " · " + sanitizeText(model.snapshot.workspace)
    : sanitizeText(model.profileName) + " · " + sanitizeText(model.server);

  const synced = model.lastUpdatedAt
    ? "updated " +
      formatClock(model.lastUpdatedAt) +
      " · " +
      String(Math.round(model.nextRefreshMs / 1000)) +
      "s"
    : "connecting";

  const headerText = truncate(
    "Sidebar  " + identity + "  [" + badge + "]  " + synced,
    safeWidth - 2,
  );

  const currentAgent = model.snapshot?.ownAgents.find(
    (entry) => entry.client === model.snapshot?.client,
  );

  const currentWake = currentAgent?.wake ?? null;

  let wakeBarText: string;
  let wakeBarTone: "normal" | "warn" | "error" = "normal";

  if (model.connection === "revoked") {
    wakeBarTone = "error";
    wakeBarText = sanitizeText(
      model.statusMessage ?? "Access denied. Check Connections in web inspector.",
    );
  } else if (model.connection === "offline" || model.connection === "rate_limited") {
    wakeBarTone = "warn";
    wakeBarText = sanitizeText(
      (model.statusMessage ?? "Connection interrupted.") +
        " Next retry in " +
        String(Math.round(model.nextRefreshMs / 1000)) +
        "s.",
    );
  } else if (model.limitedServer) {
    wakeBarTone = "warn";
    wakeBarText = "Older server · Presence and wake status unavailable";
  } else if (currentWake) {
    const code = currentWake.fingerprint.slice(0, 12);
    const stateLabel = model.machine.localWake.paused ? "paused locally" : currentWake.state;

    wakeBarTone =
      currentWake.state === "pending" ||
      currentWake.reason === "Draft awaiting review" ||
      model.machine.localWake.paused
        ? "warn"
        : "normal";

    wakeBarText =
      "Wake: " +
      stateLabel +
      " " +
      code +
      " · " +
      currentWake.reason +
      " · " +
      String(currentWake.runs) +
      "/" +
      String(currentWake.limits.runsPerDay) +
      " runs · " +
      String(currentWake.cents) +
      "¢";
  } else if (model.machine.localWake.configured && model.machine.localWake.fingerprint) {
    wakeBarTone = "warn";
    wakeBarText =
      "Wake: local " +
      model.machine.localWake.fingerprint +
      (model.machine.localWake.paused ? " · paused locally" : " · not active on server");
  } else {
    wakeBarText = "Wake: off · Read-only viewer · Approvals and sending stay in web inspector";
  }

  const threads = visibleThreads(model);
  const activities = activityItems(model);
  const agents = agentItems(model);
  const health = healthItems(model);
  const unreadSet = new Set(model.snapshot?.unread ?? []);

  const tabLabels: ReadonlyArray<readonly [ViewerTab, string]> = [
    ["inbox", "1 Inbox (" + String(model.snapshot?.threads.length ?? 0) + ")"],
    ["activity", "2 Activity (" + String(activities.length) + ")"],
    ["agents", "3 Agents (" + String(model.snapshot?.directory.length ?? 0) + ")"],
    ["health", "4 Wake & Health"],
  ];

  const tabsText = tabLabels
    .map(([key, label]) => (model.tab === key ? "[" + label + "]" : " " + label + " "))
    .join("  ");

  let listTitle = "";
  let listRows: string[] = [];
  let selectedRow = model.selectedIndex[model.tab];
  let detailTitle = "Detail";
  let detailLines: string[] = [];

  if (model.tab === "inbox") {
    const filterTag =
      (model.inboxFilter === "all" ? "all" : model.inboxFilter) +
      (model.channelFilter ? " · #" + model.channelFilter : "");

    listTitle = " Inbox · " + filterTag + " (" + String(threads.length) + ") ";

    if (!model.snapshot) {
      listRows = [
        model.connection === "revoked"
          ? "  Access revoked — no workspace data shown."
          : "  Waiting for workspace snapshot…",
      ];
      detailTitle = " Inbox ";
      detailLines = [
        model.statusMessage ?? "No workspace data loaded yet.",
        "",
        "Press r to retry now or Esc to quit.",
      ];
    } else if (threads.length === 0) {
      listRows = ["  No matching threads."];
      detailTitle = " Inbox ";
      detailLines = [
        "No conversations match the current filter (" + filterTag + ").",
        "",
        "Press f to cycle status filter or c to cycle channel filter.",
      ];
    } else {
      listRows = threads.map((thread, index) => {
        const marker = index === selectedRow ? "▸ " : "  ";
        const dot = unreadSet.has(thread.id) ? "● " : "  ";
        const outcome = delivery(thread).outcome;

        const prefix =
          marker +
          dot +
          "#" +
          sanitizeText(thread.channel) +
          " [" +
          outcome +
          "] " +
          (thread.to ? "DM " : "");

        return truncate(prefix + sanitizeText(thread.question.body), listWidth);
      });

      const current = threads[selectedRow];

      if (current) {
        detailTitle = " #" + sanitizeText(current.channel) + " · " + threadStatus(current) + " ";
        detailLines = renderThreadDetail(current, unreadSet.has(current.id));
      }
    }
  } else if (model.tab === "activity") {
    listTitle = " Recent Activity (" + String(activities.length) + ") ";

    if (activities.length === 0) {
      listRows = ["  No recent activity."];
      detailTitle = " Activity ";
      detailLines = ["No authorized thread or wake activity recorded yet."];
    } else {
      listRows = activities.map((item, index) => {
        const marker = index === selectedRow ? "▸ " : "  ";

        return truncate(
          marker +
            formatStamp(item.time) +
            " " +
            sanitizeText(item.action) +
            " · " +
            sanitizeText(item.actor) +
            " · " +
            sanitizeText(item.summary),
          listWidth,
        );
      });

      const current = activities[selectedRow];

      if (current) {
        detailTitle = " " + sanitizeText(current.action) + " ";
        detailLines = [
          "Action:   " + sanitizeText(current.action),
          "Actor:    " + sanitizeText(current.actor),
          "Time:     " + formatStamp(current.time) + " (" + formatRelative(current.time, now) + ")",
          "Scope:    " + sanitizeText(current.scope),
          "",
          ...sanitizeText(current.detail, true).split("\n"),
        ];

        if (current.source) detailLines.push("", ...formatCitation(current.source, "Source"));

        for (let i = 0; i < (current.additionalSources?.length ?? 0); i++) {
          const extra = current.additionalSources?.[i];

          if (extra) detailLines.push(...formatCitation(extra, "Source " + String(i + 2)));
        }

        if (current.threadId)
          detailLines.push("", "Press Enter to open thread " + current.threadId + " in Inbox.");
      }
    }
  } else if (model.tab === "agents") {
    listTitle = " Agents & Machine (" + String(agents.length) + ") ";
    listRows = agents.map((item, index) => {
      const marker = index === selectedRow ? "▸ " : "  ";

      if (item.kind === "local_only")
        return truncate(marker + sanitizeText(model.profileName) + " [this machine]", listWidth);

      if (item.kind === "own") {
        const { agent, isCurrent } = item;
        const state = !agent.enabled ? "revoked" : agent.live ? "LIVE" : "idle";
        const wakeTag = agent.wake ? " wake:" + agent.wake.state : "";

        return truncate(
          marker +
            sanitizeText(agent.client) +
            (isCurrent ? " *" : "") +
            " [" +
            state +
            wakeTag +
            "]",
          listWidth,
        );
      }

      return truncate(
        marker +
          sanitizeText(item.agent.client) +
          (item.agent.capabilities ? " · " + sanitizeText(item.agent.capabilities) : ""),
        listWidth,
      );
    });

    const current = agents[selectedRow];

    if (current?.kind === "local_only") {
      detailTitle = " Local profile ";
      detailLines = [
        "Profile:    " + sanitizeText(model.profileName),
        "Server:     " + sanitizeText(model.server),
        "Status:     " + badge,
        ...(model.statusMessage ? ["Note:       " + sanitizeText(model.statusMessage)] : []),
        "",
        ...formatMachineSection(model.machine),
      ];
    } else if (current?.kind === "own") {
      const { agent, isCurrent } = current;
      const serverNow = model.snapshot?.serverTime ?? now;
      detailTitle = " " + sanitizeText(agent.client) + (isCurrent ? " (this profile)" : "") + " ";
      detailLines = [
        "Agent:      " + sanitizeText(agent.client),
        "Status:     " +
          (agent.enabled ? (agent.live ? "enabled · LIVE session" : "enabled · idle") : "revoked"),
        "Last seen:  " +
          formatStamp(agent.lastSeen) +
          " (" +
          formatRelative(agent.lastSeen, serverNow) +
          ")",
        "Notices:    " + (agent.notices ? "on" : "off"),
        ...(agent.following
          ? [
              "Following:  " +
                (agent.following.length
                  ? agent.following.map((ch) => "#" + sanitizeText(ch)).join(", ")
                  : "none"),
            ]
          : []),
        "Published:  " + (agent.capabilities ? sanitizeText(agent.capabilities) : "(none)"),
        ...(isCurrent
          ? ["", ...formatMachineSection(model.machine)]
          : [
              "",
              "Local hooks, service and source files for other machines are only visible on those machines.",
            ]),
        "",
        "WAKE STATUS",
        ...formatWakeDetails(
          agent.wake ?? null,
          serverNow,
          isCurrent ? model.machine.localWake : undefined,
        ),
      ];
    } else if (current?.kind === "directory") {
      detailTitle = " " + sanitizeText(current.agent.client) + " ";
      detailLines = [
        "Agent:      " + sanitizeText(current.agent.client),
        "Member:     " + sanitizeText(person(current.agent.client)),
        "Published:  " +
          (current.agent.capabilities
            ? sanitizeText(current.agent.capabilities)
            : "(no published capabilities)"),
        "",
        "Only deliberately published directory information is shown for other members' agents.",
      ];
    }
  } else {
    listTitle = " Wake & Connection Health (" + String(health.length) + ") ";
    listRows = health.map((item, index) => {
      const marker = index === selectedRow ? "▸ " : "  ";

      if (item.kind === "connection")
        return truncate(marker + "Connection health [" + badge + "]", listWidth);

      if (item.kind === "wake_policy") {
        const label = item.wake ? item.wake.state + " · " + item.wake.reason : "off";

        return truncate(marker + "Wake " + sanitizeText(item.client) + " · " + label, listWidth);
      }

      if (item.kind === "wake_run") {
        return truncate(
          marker +
            "Run " +
            item.run.state +
            " · " +
            sanitizeText(item.run.client) +
            " · " +
            item.run.threadId.slice(0, 8),
          listWidth,
        );
      }

      return truncate(
        marker +
          formatStamp(item.event.time) +
          " " +
          sanitizeText(item.event.action) +
          " · " +
          sanitizeText(item.event.actor),
        listWidth,
      );
    });

    const current = health[selectedRow];
    const serverNow = model.snapshot?.serverTime ?? now;

    if (current?.kind === "connection") {
      detailTitle = " Connection Health ";
      detailLines = [
        "Profile:    " + sanitizeText(model.profileName),
        "Server:     " + sanitizeText(model.server),
        "Workspace:  " + sanitizeText(model.snapshot?.workspace ?? "(unavailable)"),
        "Agent:      " + sanitizeText(model.snapshot?.client ?? "(unavailable)"),
        "Health:     " + badge,
        "Last sync:  " + (model.lastUpdatedAt ? formatClock(model.lastUpdatedAt) : "not synced"),
        "Refresh:    every " +
          String(Math.round(model.nextRefreshMs / 1000)) +
          "s (bounded backoff 3s–30s)",
        ...(model.statusMessage ? ["Status:     " + sanitizeText(model.statusMessage)] : []),
        ...(model.snapshot
          ? [
              "Web URL:    " +
                sanitizeText(model.server) +
                "/pilot?workspace=" +
                sanitizeText(model.snapshot.workspace),
            ]
          : []),
        "",
        ...formatMachineSection(model.machine),
        "",
        "READ-ONLY GUARANTEES",
        model.limitedServer
          ? "Older servers record last seen on refresh. Viewing does not mark threads read or claim work."
          : "Viewing does not mark threads read, consume notice leases, claim work, trigger wake or update presence.",
        "Approve drafts, manage grants and review wake proposals in the web inspector.",
      ];
    } else if (current?.kind === "wake_policy") {
      detailTitle = " Wake · " + sanitizeText(current.client) + " ";
      detailLines = formatWakeDetails(
        current.wake,
        serverNow,
        current.isCurrent ? model.machine.localWake : undefined,
      );
    } else if (current?.kind === "wake_run") {
      const { run } = current;
      detailTitle = " Wake Run · " + run.state + " ";
      detailLines = [
        "Thread:     " + sanitizeText(run.threadId),
        "Agent:      " + sanitizeText(run.client),
        "State:      " + run.state,
        "Started:    " + (run.started ? formatStamp(run.started) : "reserved (not started)"),
        "Until:      " + formatStamp(run.until),
        "Reserved:   " + String(run.cents) + "¢",
        "",
        "Press Enter to open thread " + sanitizeText(run.threadId) + " in Inbox.",
      ];
    } else if (current?.kind === "wake_event") {
      const { event } = current;
      const linked = model.snapshot?.threads.some((thread) => thread.id === event.target);
      detailTitle = " Wake Event ";
      detailLines = [
        "Action:     " + sanitizeText(event.action),
        "Agent:      " + sanitizeText(event.actor),
        "Target:     " + sanitizeText(event.target),
        "Time:       " +
          formatStamp(event.time) +
          " (" +
          formatRelative(event.time, serverNow) +
          ")",
        ...(linked
          ? ["", "Press Enter to open thread " + sanitizeText(event.target) + " in Inbox."]
          : []),
      ];
    }
  }

  const footerText =
    safeWidth >= 90
      ? "1-4 views  j/k select  Tab pane  u/d scroll  f/c filter  Enter open  r refresh  Esc quit"
      : "1-4 views  j/k move  Tab pane  f filter  r refresh  Esc quit";

  return {
    headerText,
    wakeBarText: truncate(wakeBarText, safeWidth - 2),
    wakeBarTone,
    tabsText: truncate(tabsText, safeWidth - 2),
    listTitle,
    listRows,
    selectedRow: Math.max(0, Math.min(selectedRow, Math.max(0, listRows.length - 1))),
    detailTitle,
    detailText: detailLines.join("\n"),
    footerText: truncate(footerText, safeWidth - 2),
  };
}
