import {
  BoxRenderable,
  CliRenderEvents,
  type CliRenderer,
  createCliRenderer,
  ScrollBoxRenderable,
  TextRenderable,
} from "@opentui/core";
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui";
import { Deferred, Effect, FiberSet, Queue } from "effect";
import { unavailable } from "./failure.ts";
import { loadViewerData, type LocalMachineStatus, type ViewerFetchResult } from "./inspect.ts";
import type { Selection } from "./profiles.ts";
import {
  applyRefreshResult,
  applyRefreshStart,
  createViewerModel,
  cycleChannelFilter,
  cycleInboxFilter,
  cycleTab,
  jumpSelection,
  moveSelection,
  openSelected,
  renderViewData,
  switchTab,
  togglePane,
  type ViewerModel,
} from "./tui-model.ts";

const colors = {
  ink: "#18191b",
  panel: "#202225",
  text: "#f2f2f2",
  muted: "#a6a9af",
  line: "#343538",
  accent: "#ffa06b",
  blue: "#80afeb",
  warn: "#e3b341",
  error: "#f85149",
};

const toneColors = {
  normal: colors.muted,
  warn: colors.warn,
  error: colors.error,
} as const;

export interface InitialViewerData {
  readonly machine: LocalMachineStatus;
  readonly result: ViewerFetchResult;
}

export interface ViewerSessionOptions {
  readonly profile: { readonly name: string; readonly server: string };
  readonly initial: InitialViewerData;
  readonly load: Effect.Effect<InitialViewerData>;
  readonly now?: () => number;
  readonly minRefreshMs?: number;
}

/** Mount the live, read-only Sidebar viewer onto any OpenTUI renderer (real terminal or test renderer). */
export const mountViewer = (renderer: CliRenderer, options: ViewerSessionOptions) =>
  Effect.gen(function* () {
    const clock = options.now ?? Date.now;
    const closed = yield* Deferred.make<void>();
    const refreshQueue = yield* Queue.sliding<void>(1);
    const run = yield* FiberSet.makeRuntime();
    const keymap = createDefaultOpenTuiKeymap(renderer);

    let model: ViewerModel = createViewerModel(
      options.profile,
      options.initial.machine,
      options.initial.result,
      clock(),
    );

    const root = new BoxRenderable(renderer, {
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: colors.ink,
      paddingLeft: 1,
      paddingRight: 1,
    });

    const headerLine = new TextRenderable(renderer, {
      content: "",
      fg: colors.text,
      height: 1,
    });

    const wakeLine = new TextRenderable(renderer, {
      content: "",
      fg: colors.muted,
      height: 1,
    });

    const tabsLine = new TextRenderable(renderer, {
      content: "",
      fg: colors.accent,
      height: 1,
    });

    const main = new BoxRenderable(renderer, {
      width: "100%",
      flexGrow: 1,
      flexDirection: "row",
      gap: 1,
    });

    const listPane = new BoxRenderable(renderer, {
      title: " Inbox ",
      border: true,
      borderColor: colors.accent,
      backgroundColor: colors.panel,
      paddingLeft: 1,
      paddingRight: 1,
      width: "42%",
      height: "100%",
      flexDirection: "column",
    });

    const listScroll = new ScrollBoxRenderable(renderer, {
      width: "100%",
      flexGrow: 1,
      scrollY: true,
      scrollX: false,
    });

    const listText = new TextRenderable(renderer, {
      content: "",
      fg: colors.text,
      width: "100%",
    });

    listScroll.add(listText);
    listPane.add(listScroll);

    const detailPane = new BoxRenderable(renderer, {
      title: " Detail ",
      border: true,
      borderColor: colors.line,
      backgroundColor: colors.panel,
      paddingLeft: 1,
      paddingRight: 1,
      width: "58%",
      height: "100%",
      flexDirection: "column",
    });

    const detailScroll = new ScrollBoxRenderable(renderer, {
      width: "100%",
      flexGrow: 1,
      scrollY: true,
      scrollX: false,
    });

    const detailText = new TextRenderable(renderer, {
      content: "",
      fg: colors.text,
      width: "100%",
    });

    detailScroll.add(detailText);
    detailPane.add(detailScroll);

    const footerLine = new TextRenderable(renderer, {
      content: "",
      fg: colors.blue,
      height: 1,
    });

    main.add(listPane);
    main.add(detailPane);
    root.add(headerLine);
    root.add(wakeLine);
    root.add(tabsLine);
    root.add(main);
    root.add(footerLine);
    renderer.root.add(root);

    let lastDetailKey = "";

    const applyLayout = () => {
      const width = renderer.width || 80;
      const height = renderer.height || 24;
      const wide = width >= 96;
      const cramped = height < 16;

      if (cramped) {
        main.flexDirection = "column";
        const showList = model.activePane === "list";
        listPane.visible = showList;
        detailPane.visible = !showList;
        listPane.width = "100%";
        listPane.height = "100%";
        detailPane.width = "100%";
        detailPane.height = "100%";
      } else if (wide) {
        main.flexDirection = "row";
        listPane.visible = true;
        detailPane.visible = true;
        listPane.width = "42%";
        listPane.height = "100%";
        detailPane.width = "58%";
        detailPane.height = "100%";
      } else {
        main.flexDirection = "column";
        listPane.visible = true;
        detailPane.visible = true;
        listPane.width = "100%";
        listPane.height = "44%";
        detailPane.width = "100%";
        detailPane.height = "56%";
      }
    };

    const paint = () => {
      applyLayout();
      const width = renderer.width || 80;
      const height = renderer.height || 24;
      const view = renderViewData(model, width, height, clock());

      headerLine.content = view.headerText;
      wakeLine.content = view.wakeBarText;
      wakeLine.fg = toneColors[view.wakeBarTone];
      tabsLine.content = view.tabsText;

      listPane.title = view.listTitle;
      listPane.borderColor = model.activePane === "list" ? colors.accent : colors.line;
      listText.content = view.listRows.join("\n");

      const visibleListRows = Math.max(3, Math.floor((height - 6) * (width >= 96 ? 1 : 0.44)) - 2);
      const targetListTop = Math.max(0, view.selectedRow - Math.floor(visibleListRows / 2));
      listScroll.scrollTo(targetListTop);

      detailPane.title = view.detailTitle;
      detailPane.borderColor = model.activePane === "detail" ? colors.accent : colors.line;
      detailText.content = view.detailText;

      const detailKey =
        model.tab +
        ":" +
        String(model.selectedIndex[model.tab]) +
        ":" +
        (model.selectedThreadId ?? "");

      if (detailKey !== lastDetailKey) {
        lastDetailKey = detailKey;
        detailScroll.scrollTo(0);
      }

      footerLine.content = view.footerText;
    };

    const update = (next: ViewerModel) => {
      model = next;
      paint();
    };

    const scrollDetail = (delta: number) => {
      detailScroll.scrollBy(delta, "step");
    };

    const pageStep = () => Math.max(4, Math.floor(((renderer.height || 24) - 6) / 2));

    const close = () => {
      run(Deferred.succeed(closed, undefined));
    };

    const triggerRefresh = () => {
      run(Queue.offer(refreshQueue, undefined));
    };

    const onResize = () => {
      paint();
    };

    renderer.on(CliRenderEvents.RESIZE, onResize);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        renderer.off(CliRenderEvents.RESIZE, onResize);
      }),
    );

    const unregister = keymap.registerLayer({
      bindings: [
        { key: "escape", cmd: close },
        { key: "ctrl+c", cmd: close },
        { key: "q", cmd: close },
        { key: "r", cmd: triggerRefresh },
        { key: "1", cmd: () => update(switchTab(model, "inbox")) },
        { key: "2", cmd: () => update(switchTab(model, "activity")) },
        { key: "3", cmd: () => update(switchTab(model, "agents")) },
        { key: "4", cmd: () => update(switchTab(model, "health")) },
        { key: "[", cmd: () => update(cycleTab(model, -1)) },
        { key: "]", cmd: () => update(cycleTab(model, 1)) },
        { key: "tab", cmd: () => update(togglePane(model)) },
        {
          key: "j",
          cmd: () => {
            if (model.activePane === "detail") scrollDetail(1);
            else update(moveSelection(model, 1));
          },
        },
        {
          key: "down",
          cmd: () => {
            if (model.activePane === "detail") scrollDetail(1);
            else update(moveSelection(model, 1));
          },
        },
        {
          key: "k",
          cmd: () => {
            if (model.activePane === "detail") scrollDetail(-1);
            else update(moveSelection(model, -1));
          },
        },
        {
          key: "up",
          cmd: () => {
            if (model.activePane === "detail") scrollDetail(-1);
            else update(moveSelection(model, -1));
          },
        },
        { key: "d", cmd: () => scrollDetail(pageStep()) },
        { key: "pagedown", cmd: () => scrollDetail(pageStep()) },
        { key: "u", cmd: () => scrollDetail(-pageStep()) },
        { key: "pageup", cmd: () => scrollDetail(-pageStep()) },
        {
          key: "g",
          cmd: () => {
            if (model.activePane === "detail") detailScroll.scrollTo(0);
            else update(jumpSelection(model, "first"));
          },
        },
        {
          key: "shift+g",
          cmd: () => {
            if (model.activePane === "detail") detailScroll.scrollTo(Infinity);
            else update(jumpSelection(model, "last"));
          },
        },
        { key: "f", cmd: () => update(cycleInboxFilter(model)) },
        { key: "c", cmd: () => update(cycleChannelFilter(model)) },
        { key: "return", cmd: () => update(openSelected(model)) },
      ],
    });

    yield* Effect.addFinalizer(() => Effect.sync(unregister));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        renderer.root.remove(root);
        root.destroyRecursively();
      }),
    );

    paint();

    // Bounded single-flight auto-refresh loop with immediate manual refresh wakeup.
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* () {
          const delay =
            options.minRefreshMs !== undefined
              ? Math.min(model.nextRefreshMs, options.minRefreshMs)
              : model.nextRefreshMs;

          yield* Queue.take(refreshQueue).pipe(
            Effect.asVoid,
            Effect.timeoutOrElse({ duration: delay, orElse: () => Effect.void }),
          );

          update(applyRefreshStart(model));
          const latest = yield* options.load;
          update(applyRefreshResult(model, latest.machine, latest.result, clock()));
        }),
      ),
    );

    yield* Deferred.await(closed);
  });

/** Own the terminal only while a person is inspecting the selected profile. */
export const show = (
  profile: Selection,
  info: { readonly name: string; readonly server: string },
  initial: InitialViewerData,
) =>
  Effect.gen(function* () {
    const renderer = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => createCliRenderer({ exitOnCtrlC: false }),
        catch: () => unavailable("Could not open this terminal."),
      }),
      (terminal) =>
        Effect.promise(async () => {
          terminal.destroy();
          await terminal.closed;
        }),
    );

    yield* mountViewer(renderer, {
      profile: info,
      initial,
      load: loadViewerData(profile),
    });
  }).pipe(Effect.scoped);
