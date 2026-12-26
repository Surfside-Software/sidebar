import { person } from "../../src/exchange.ts";
import type { Citation, Thread } from "../../src/inbox.ts";

type CitationEntry = typeof Citation.Type;

import { traceEvents } from "../../src/trace.ts";
import type {
  DirectoryAgentView,
  OwnAgentView,
  ViewerSnapshot,
  WakeActivityView,
  WakeRunView,
  WakeView,
} from "../../src/view.ts";
import type { LocalMachineStatus, ViewerFetchResult } from "./inspect.ts";

const viewerTabs = ["inbox", "activity", "agents", "health"] as const;

export type ViewerTab = (typeof viewerTabs)[number];

const inboxFilters = [
  "all",
  "unread",
  "waiting",
  "review",
  "answered",
  "accepted",
  "closed",
] as const;

type InboxFilter = (typeof inboxFilters)[number];

const MIN_REFRESH_MS = 3000;
const MAX_REFRESH_MS = 30000;
const RATE_LIMIT_MIN_MS = 15000;

interface ActivityItem {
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

type AgentListItem =
  | { readonly kind: "own"; readonly agent: OwnAgentView; readonly isCurrent: boolean }
  | { readonly kind: "directory"; readonly agent: DirectoryAgentView }
  | { readonly kind: "local_only" };

type HealthListItem =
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
  const threadIds = new Set<string>();

  for (const thread of model.snapshot.threads) {
    const threadId = thread.id;
    threadIds.add(threadId);

    for (const event of traceEvents(thread)) {
      items.push({
        time: event.time,
        action: event.action,
        actor: event.actor,
        scope: "#" + thread.channel,
        summary: event.detail,
        detail: event.detail,
        threadId,
        ...(event.message?.source ? { source: event.message.source } : undefined),
        ...(event.message?.additionalSources
          ? { additionalSources: event.message.additionalSources }
          : undefined),
      });
    }

    if (thread.claim?.reviewing) {
      const draft = thread.claim.draft;
      items.push({
        time: draft?.time ?? thread.claim.expires,
        action: "Draft pending",
        actor: thread.claim.client,
        scope: "#" + thread.channel,
        summary: draft ? draft.body : "Draft awaiting review",
        detail: draft
          ? draft.body + "\n\nReview and approve or discard in the web inspector."
          : "A private draft is awaiting review by its author.",
        threadId,
        ...(draft?.source ? { source: draft.source } : undefined),
        ...(draft?.additionalSources ? { additionalSources: draft.additionalSources } : undefined),
      });
    }

    for (const other of thread.claims ?? []) {
      if (!other.reviewing) continue;
      items.push({
        time: other.expires,
        action: "Reviewing",
        actor: other.client,
        scope: "#" + thread.channel,
        summary: "Draft awaiting review by " + person(other.client),
        detail: "Another participant has a private draft awaiting their review.",
        threadId,
      });
    }
  }

  for (const entry of model.snapshot.wakeActivity) {
    const linked = threadIds.has(entry.target);
    items.push({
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

  const others = model.snapshot.directory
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

/** Wake history can include older threads beyond the read-only inbox page. */
export function healthThreadId(model: ViewerModel, item: HealthListItem | undefined) {
  if (item?.kind !== "wake_run" && item?.kind !== "wake_event") return;
  const id = item.kind === "wake_run" ? item.run.threadId : item.event.target;

  return model.snapshot?.threads.find((thread) => thread.id === id)?.id;
}

export function openSelected(model: ViewerModel): ViewerModel {
  let selectedThreadId: string | undefined;

  if (model.tab === "activity") {
    selectedThreadId = activityItems(model)[model.selectedIndex.activity]?.threadId;
  } else if (model.tab === "health") {
    selectedThreadId = healthThreadId(model, healthItems(model)[model.selectedIndex.health]);
  }

  if (!selectedThreadId) return { ...model, activePane: "detail" };

  return clampSelection({
    ...model,
    tab: "inbox",
    inboxFilter: "all",
    channelFilter: null,
    selectedThreadId,
    activePane: "detail",
  });
}
