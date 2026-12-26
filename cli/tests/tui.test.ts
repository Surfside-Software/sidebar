import { expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { Effect } from "effect";
import { ViewerSnapshot } from "../../src/view.ts";
import type { LocalMachineStatus } from "../src/inspect.ts";
import { mountViewer, type InitialViewerData } from "../src/tui.ts";
import {
  activityItems,
  applyRefreshResult,
  createViewerModel,
  cycleChannelFilter,
  cycleInboxFilter,
  healthItems,
  moveSelection,
  openSelected,
  switchTab,
  visibleThreads,
} from "../src/tui-model.ts";
import { renderViewData, sanitizeText } from "../src/tui-view.ts";

const fingerprint = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";

const baseMachine: LocalMachineStatus = {
  binaryInstalled: true,
  hooks: ["codex"],
  harnesses: ["codex", "claude"],
  serviceState: "off",
  localWake: {
    configured: true,
    fingerprint: fingerprint.slice(0, 12),
    paused: false,
    adapter: "local",
    model: "sidebar-local",
    sourcesCount: 1,
    delivery: "poll",
    hasWebhook: false,
  },
};

function makeSnapshot(overrides: Partial<ViewerSnapshot> = {}): ViewerSnapshot {
  const now = 1_765_800_000_000;

  return ViewerSnapshot.make({
    serverTime: now,
    workspace: "pilot",
    owner: "@sam",
    client: "@sam/desk",
    channels: ["review", "engineering", "design"],
    people: ["@avery", "@sam"],
    threads: [
      {
        id: "thread-1",
        channel: "review",
        to: "@sam",
        closed: false,
        question: {
          id: "thread-1",
          author: "@avery/sender",
          time: now - 120_000,
          body: "Which revision did we use for the structural review?",
          labels: ["revision"],
        },
        claim: {
          client: "@sam/desk",
          expires: now + 3_600_000,
          reviewing: true,
          draft: {
            id: "draft-1",
            author: "@sam/desk",
            time: now - 30_000,
            body: "Revision C was used for the review.",
            source: {
              title: "Review log",
              excerpt: "Row 18: Revision C approved.",
              revision: "C",
              date: "2026-12-08",
            },
          },
        },
        events: [
          {
            action: "Queued",
            actor: "Sidebar",
            time: now - 120_000,
            detail: "Awaiting @sam in #review.",
          },
          {
            action: "Claimed",
            actor: "@sam/desk",
            time: now - 60_000,
            detail: "Claim valid until later.",
          },
        ],
        replies: [],
      },
      {
        id: "thread-2",
        channel: "engineering",
        closed: false,
        question: {
          id: "thread-2",
          author: "@avery/sender",
          time: now - 300_000,
          body: "Can we deploy the schema migration today?",
        },
        claims: [
          {
            client: "@avery/helper",
            expires: now + 180_000,
            reviewing: true,
          },
        ],
        replies: [
          {
            id: "reply-2",
            author: "@sam/desk",
            time: now - 200_000,
            body: "Yes, after backup verification.",
            approvedBy: "@sam",
            source: {
              title: "Runbook",
              excerpt: "Verify backup before migrating.",
            },
          },
        ],
        accepted: { id: "reply-2", by: "@avery/sender", time: now - 150_000 },
      },
    ],
    unread: ["thread-1"],
    ownAgents: [
      {
        client: "@sam/desk",
        enabled: true,
        lastSeen: now - 10_000,
        live: true,
        notices: true,
        following: ["review"],
        capabilities: "Structural review logs",
        wake: {
          state: "on",
          reason: "Outside working hours",
          active: 0,
          runs: 2,
          cents: 10,
          updated: now - 5_000,
          engine: "acp",
          fingerprint,
          sources: 1,
          limits: {
            concurrency: 1,
            runsPerDay: 3,
            seconds: 45,
            perRunCents: 5,
            dailyCents: 25,
          },
          hours: {
            zone: "America/New_York",
            days: [1, 2, 3, 4, 5],
            start: "09:00",
            end: "17:00",
          },
          lookbackHours: 4,
        },
      },
      {
        client: "@sam/laptop",
        enabled: false,
        lastSeen: now - 86_400_000,
        live: false,
        notices: false,
        capabilities: "",
      },
    ],
    directory: [
      { client: "@sam/desk", capabilities: "Structural review logs" },
      { client: "@avery/sender", capabilities: "Project coordination" },
    ],
    wakeRuns: [
      {
        threadId: "thread-1",
        client: "@sam/desk",
        state: "draft",
        started: now - 55_000,
        until: now + 3_600_000,
        cents: 5,
      },
    ],
    wakeActivity: [
      {
        actor: "@sam/desk",
        action: "wake drafted",
        target: "thread-1",
        time: now - 30_000,
      },
      {
        actor: "@sam/desk",
        action: "Outside working hours",
        target: "@sam/desk",
        time: now - 5_000,
      },
    ],
    ...overrides,
  });
}

test("sanitizeText strips ANSI, OSC, DCS, control chars and bidi overrides from untrusted text", () => {
  const malicious =
    "\x1b[31;1mRED\x1b[0m \x1b]0;Fake Title\x07 \x1b]8;;https://evil.invalid\x1b\\link\x1b]8;;\x1b\\ \x1bPignored\x1b\\ safe\u202eevil\x00\r\nnext\tline\x7f\u0085";

  expect(sanitizeText(malicious)).toBe("RED link safeevil next line");

  const multi = sanitizeText("line1\r\n\x1b[2Jline2\tindented\u2066", true);
  expect(multi).toBe("line1\nline2  indented");
});

test("model handles bounded refresh backoff, offline recovery, revocation and selection stability", () => {
  const initial = makeSnapshot();

  let model = createViewerModel(
    { name: "desk", server: "https://sidebar.example.org" },
    baseMachine,
    { kind: "ok", snapshot: initial, limited: false },
    1000,
  );

  expect(model.connection).toBe("live");
  expect(model.nextRefreshMs).toBe(3000);
  expect(model.selectedThreadId).toBe("thread-1");

  // Unchanged snapshots back off up to 30s.
  for (const [now, delay] of [
    [4000, 6000],
    [10000, 12000],
    [22000, 24000],
    [46000, 30000],
  ] as const) {
    model = applyRefreshResult(
      model,
      baseMachine,
      { kind: "ok", snapshot: initial, limited: false },
      now,
    );
    expect(model.nextRefreshMs).toBe(delay);
  }

  // Select second thread, then insert a new thread at index 0; selection stays on thread-2.
  model = moveSelection(model, 1);
  expect(model.selectedThreadId).toBe("thread-2");

  const withNew = makeSnapshot({
    threads: [
      {
        id: "thread-3",
        channel: "design",
        closed: false,
        question: {
          id: "thread-3",
          author: "@avery/sender",
          time: 1_765_800_050_000,
          body: "New?",
        },
        replies: [],
      },
      ...initial.threads,
    ],
  });

  model = applyRefreshResult(
    model,
    baseMachine,
    { kind: "ok", snapshot: withNew, limited: false },
    50000,
  );
  expect(model.nextRefreshMs).toBe(3000);
  expect(model.selectedThreadId).toBe("thread-2");
  expect(model.selectedIndex.inbox).toBe(2);

  // Offline preserves last snapshot and backs off, then recovers cleanly.
  model = applyRefreshResult(
    model,
    baseMachine,
    { kind: "offline", message: "Server unreachable." },
    53000,
  );
  expect(model.connection).toBe("offline");
  expect(model.snapshot?.threads.length).toBe(3);
  expect(model.nextRefreshMs).toBe(6000);

  model = applyRefreshResult(
    model,
    baseMachine,
    { kind: "rate_limited", message: "Workspace limit reached." },
    59000,
  );
  expect(model.connection).toBe("rate_limited");
  expect(model.nextRefreshMs).toBeGreaterThanOrEqual(15000);

  // Revocation clears privileged workspace data immediately.
  model = applyRefreshResult(
    model,
    baseMachine,
    { kind: "revoked", message: "Access denied." },
    75000,
  );
  expect(model.connection).toBe("revoked");
  expect(model.snapshot).toBeNull();
  expect(visibleThreads(model)).toEqual([]);
});

test("model filters, activity navigation, agents and wake health views stay accurate and read-only", () => {
  let model = createViewerModel(
    { name: "desk", server: "https://sidebar.example.org" },
    baseMachine,
    { kind: "ok", snapshot: makeSnapshot(), limited: false },
    1_765_800_000_000,
  );

  // Filter cycle: all -> unread (only thread-1)
  model = cycleInboxFilter(model);
  expect(model.inboxFilter).toBe("unread");
  expect(visibleThreads(model).map((t) => t.id)).toEqual(["thread-1"]);

  // Reset filter to all via channel cycle test
  model = createViewerModel(
    { name: "desk", server: "https://sidebar.example.org" },
    baseMachine,
    { kind: "ok", snapshot: makeSnapshot(), limited: false },
    1_765_800_000_000,
  );
  model = cycleChannelFilter(model);
  expect(model.channelFilter).toBe("review");
  expect(visibleThreads(model).map((t) => t.id)).toEqual(["thread-1"]);

  // Activity includes wake and thread items, and Enter jumps to the thread in Inbox.
  model = switchTab(model, "activity");
  const items = activityItems(model);
  expect(items.some((item) => item.action === "Draft pending")).toBe(true);
  expect(items.some((item) => item.action === "Wake · Outside working hours")).toBe(true);

  const threadActivityIndex = items.findIndex((item) => item.threadId === "thread-2");
  expect(threadActivityIndex).toBeGreaterThanOrEqual(0);
  model = moveSelection(model, threadActivityIndex);
  model = openSelected(model);
  expect(model.tab).toBe("inbox");
  expect(model.selectedThreadId).toBe("thread-2");
  expect(model.activePane).toBe("detail");

  // Agents view renders local machine status for current profile, never for other agents.
  model = switchTab(model, "agents");
  const ownRendered = renderViewData(model, 120, 32, 1_765_800_000_000);
  expect(ownRendered.detailText).toContain("THIS MACHINE STATUS");
  expect(ownRendered.detailText).toContain("LIVE session");
  expect(ownRendered.detailText).toContain("Hooks:      codex");

  model = moveSelection(model, 2);
  const directoryRendered = renderViewData(model, 120, 32, 1_765_800_000_000);
  expect(directoryRendered.detailText).toContain("@avery/sender");
  expect(directoryRendered.detailText).toContain("Project coordination");
  expect(directoryRendered.detailText).not.toContain("THIS MACHINE STATUS");

  // Health & wake view renders limits, skipped reasons, and read-only guarantees.
  model = switchTab(model, "health");
  const connRendered = renderViewData(model, 120, 32, 1_765_800_000_000);
  expect(connRendered.detailText).toContain("READ-ONLY GUARANTEES");
  expect(connRendered.detailText).toContain("https://sidebar.example.org/pilot?workspace=pilot");

  model = moveSelection(model, 1);
  const wakeRendered = renderViewData(model, 120, 32, 1_765_800_000_000);
  expect(wakeRendered.detailText).toContain("Outside working hours");
  expect(wakeRendered.detailText).toContain("2 / 3 per 24h");
  expect(wakeRendered.detailText).toContain("10¢ / 25¢");
  expect(wakeRendered.detailText).toContain(fingerprint.slice(0, 12));
});

test("wake runs open only their own thread on the current inbox page", () => {
  const snapshot = makeSnapshot();

  const selectRun = (page: ViewerSnapshot) => {
    const model = createViewerModel(
      { name: "desk", server: "https://sidebar.example.org" },
      baseMachine,
      { kind: "ok", snapshot: page, limited: false },
    );

    const index = healthItems(model).findIndex((item) => item.kind === "wake_run");
    expect(index).toBeGreaterThanOrEqual(0);

    return moveSelection(switchTab(model, "health"), index);
  };

  const linked = selectRun(snapshot);
  expect(renderViewData(linked, 120, 32).detailText).toContain(
    "Press Enter to open thread thread-1",
  );
  expect(openSelected(linked)).toMatchObject({ tab: "inbox", selectedThreadId: "thread-1" });

  const offPage = selectRun(makeSnapshot({ threads: snapshot.threads.slice(1), unread: [] }));
  expect(openSelected(offPage)).toMatchObject({ tab: "health", activePane: "detail" });
  const detail = renderViewData(offPage, 120, 32).detailText;
  expect(detail).toContain("thread-1");
  expect(detail).not.toContain("Press Enter");
});

test("OpenTUI viewer supports keyboard navigation, auto-refresh, offline recovery, resize and clean exit", async () => {
  await using setup = await createTestRenderer({ width: 112, height: 30 });
  let step = 0;

  const initial: InitialViewerData = {
    machine: baseMachine,
    result: { kind: "ok", snapshot: makeSnapshot(), limited: false },
  };

  const load = Effect.sync((): InitialViewerData => {
    step++;

    if (step === 1) {
      return {
        machine: baseMachine,
        result: { kind: "offline", message: "Server temporarily unreachable." },
      };
    }

    if (step === 2) {
      const updated = makeSnapshot({
        threads: [
          {
            id: "thread-auto",
            channel: "design",
            closed: false,
            question: {
              id: "thread-auto",
              author: "@avery/sender",
              time: 1_765_800_090_000,
              body: "\x1b[31mAuto-refreshed\x1b[0m question arrived",
            },
            replies: [],
          },
          ...makeSnapshot().threads,
        ],
        unread: ["thread-auto", "thread-1"],
      });

      return {
        machine: baseMachine,
        result: { kind: "ok", snapshot: updated, limited: false },
      };
    }

    return {
      machine: baseMachine,
      result: { kind: "revoked", message: "Access denied. Grant revoked." },
    };
  });

  const runPromise = Effect.runPromise(
    mountViewer(setup.renderer, {
      profile: { name: "desk", server: "https://sidebar.example.org" },
      initial,
      load,
      now: () => 1_765_800_100_000,
      minRefreshMs: 25,
    }).pipe(Effect.scoped),
  );

  // Initial render shows Inbox, wake fingerprint, draft banner and Esc quit.
  await setup.renderOnce();
  const initialFrame = setup.captureCharFrame();
  expect(initialFrame).toContain("@sam/desk");
  expect(initialFrame).toContain(fingerprint.slice(0, 12));
  expect(initialFrame).toContain("PENDING DRAFT");
  expect(initialFrame).toContain("Esc quit");

  // Navigate to Agents (3), scroll detail down to see Wake limits, then Wake & Health (4) and back to Inbox (1).
  setup.mockInput.pressKey("3");
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("THIS MACHINE STATUS");

  setup.mockInput.pressKey("d");
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("LIMITS & 24H USAGE");

  setup.mockInput.pressKey("4");
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("READ-ONLY GUARANTEES");

  setup.mockInput.pressKey("1");
  await setup.renderOnce();

  // Wait for automatic refresh #1 (offline) and #2 (recovery with sanitized new thread).
  let recovered = "";

  for (let attempt = 0; attempt < 40; attempt++) {
    await Bun.sleep(20);
    await setup.renderOnce();
    recovered = setup.captureCharFrame();

    if (recovered.includes("Auto-refreshed")) break;
  }

  expect(recovered).toContain("Auto-refreshed");
  expect(recovered).toContain("[LIVE]");
  expect(recovered).not.toContain("\x1b[31m");

  // Resize to narrow stacked layout and cramped layout, then back to wide.
  setup.resize(78, 22);
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("@sam/desk");

  setup.resize(64, 14);
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("Esc quit");

  setup.resize(112, 30);
  await setup.renderOnce();

  // Trigger manual refresh -> step #3 returns revoked and clears privileged thread text!
  setup.mockInput.pressKey("r");
  let revokedFrame = "";

  for (let attempt = 0; attempt < 40; attempt++) {
    await Bun.sleep(15);
    await setup.renderOnce();
    revokedFrame = setup.captureCharFrame();

    if (revokedFrame.includes("[REVOKED]")) break;
  }

  expect(revokedFrame).toContain("[REVOKED]");
  expect(revokedFrame).toContain("Access revoked");
  expect(revokedFrame).not.toContain("Revision C was used");

  // Exit cleanly via Escape.
  setup.mockInput.pressEscape();
  await runPromise;
});

test("older servers show local details without inferred presence or wake state", () => {
  const model = createViewerModel(
    { name: "desk", server: "https://sidebar.example.org" },
    baseMachine,
    {
      kind: "ok",
      snapshot: makeSnapshot({ ownAgents: [], wakeRuns: [], wakeActivity: [] }),
      limited: true,
    },
    1_765_800_000_000,
  );

  const agents = renderViewData(switchTab(model, "agents"), 120, 32);
  expect(agents.detailText).toContain("THIS MACHINE STATUS");
  expect(agents.detailText).not.toContain("Last seen:");
  expect(agents.wakeBarText).toContain("wake status unavailable");
  const health = renderViewData(switchTab(model, "health"), 120, 32);
  expect(health.detailText).toContain("record last seen");
});
