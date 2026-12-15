import { BoxRenderable, createCliRenderer, TextRenderable } from "@opentui/core";
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui";
import { Deferred, Effect, FiberSet } from "effect";
import { unavailable } from "./failure.ts";
import { inspect, lines, type Status } from "./inspect.ts";
import type { Selection } from "./profiles.ts";

/** Own the terminal only while a person is inspecting the selected connection. */
export const show = (profile: Selection, status: Status) =>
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

    const closed = yield* Deferred.make<void>();
    const run = yield* FiberSet.makeRuntime();
    const keymap = createDefaultOpenTuiKeymap(renderer);

    const box = new BoxRenderable(renderer, {
      title: " Sidebar · connection ",
      border: true,
      borderColor: "#5e92d7",
      padding: 1,
      width: "100%",
      height: "100%",
    });

    const summary = new TextRenderable(renderer, {
      content: lines(status).join("\n"),
      flexGrow: 1,
    });

    box.add(summary);
    box.add(new TextRenderable(renderer, { content: "R refresh    Esc quit", fg: "#80afeb" }));
    renderer.root.add(box);

    const close = () => {
      run(Deferred.succeed(closed, undefined));
    };

    const refresh = () => {
      run(
        inspect(profile).pipe(
          Effect.match({
            onSuccess: (value) => {
              summary.content = lines(value).join("\n");
            },
            onFailure: (error) => {
              summary.content = error.message;
            },
          }),
        ),
      );
    };

    const unregister = keymap.registerLayer({
      bindings: [
        { key: "escape", cmd: close },
        { key: "ctrl+c", cmd: close },
        { key: "r", cmd: refresh },
      ],
    });

    yield* Effect.addFinalizer(() => Effect.sync(unregister));

    yield* Deferred.await(closed);
  }).pipe(Effect.scoped);
