import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { Argument, CliConfig, CliOutput, Command, Flag, GlobalFlag } from "effect/cli";
import { AgentResult } from "../../src/agents.ts";
import { definitions } from "../../src/tools.ts";
import packageJson from "../package.json" with { type: "json" };
import { call, request } from "./client.ts";
import { ClientFailure, invalid, unavailable } from "./failure.ts";
import { inspect, lines } from "./inspect.ts";
import { installationPaths, profiles, select } from "./profiles.ts";
import { setup } from "./setup.ts";

const root = Command.make("sidebar").pipe(
  Command.withDescription("Connect a local agent to one Sidebar installation."),
  Command.withSharedFlags({
    profile: Flag.String("profile").pipe(Flag.withAlias("p"), Flag.withDefault("work")),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  }),
);

const options = Effect.gen(function* () {
  const { profile, json } = yield* root;
  const paths = installationPaths();

  if (paths instanceof ClientFailure) return yield* paths;
  const selected = select(paths, profile);

  if (selected instanceof ClientFailure) return yield* selected;

  return { profile: selected, json };
});

const output = <A>(data: A) => Console.log(JSON.stringify({ ok: true, data }));

const report = <A>(json: boolean, data: A, render: (data: A) => string) =>
  json ? output(data) : Console.log(render(data));

const pretty = <A>(value: A) => JSON.stringify(value, null, 2);

const onboard = Command.make(
  "setup",
  {
    server: Flag.String("server").pipe(Flag.optional),
  },
  ({ server }) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;

      const info = yield* setup(
        profile,
        Option.getOrElse(server, () => ""),
        json,
      );

      yield* report(json, info, () => "Sidebar connected.");
    }),
).pipe(
  Command.withDescription(
    "Pair a new local profile in your browser. Supply --server https://host.",
  ),
);

const list = Command.make("profiles", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const list = yield* profiles(profile);

    yield* report(
      json,
      list,
      (items) =>
        items.map((item) => item.name + "  " + (item.server ?? "needs sign-in")).join("\n") ||
        "No profiles yet.",
    );
  }),
).pipe(Command.withDescription("List local profiles and installation origins."));

const status = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const info = yield* inspect(profile);

    yield* report(json, info, (value) => lines(value).join("\n"));
  }),
).pipe(Command.withDescription("Check the selected grant and connection."));

const agents = Command.make("agents", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const info = yield* inspect(profile);

    yield* report(json, info.agents, (values) => values.join("\n"));
  }),
).pipe(Command.withDescription("List addressable agents in this workspace."));

const execute = Command.make("call", { tool: Argument.String("tool") }, ({ tool }) =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const result = yield* call(profile, tool);

    yield* report(json, result, pretty);
  }),
).pipe(Command.withDescription("Call a sidebar_* tool with JSON arguments from stdin."));

const schema = Command.make("schema", {}, () =>
  Effect.gen(function* () {
    const { json } = yield* root;
    yield* report(
      json,
      {
        version: packageJson.version,
        flags: ["--profile NAME", "--json"],
        commands: [...commands.map((entry) => entry.name), "schema"],
        tools: definitions.map((entry) => entry.tool),
        schemas: {
          AgentResult: Schema.toJsonSchemaDocument(AgentResult),
          Error: Schema.toJsonSchemaDocument(Schema.Struct(ClientFailure.fields)),
        },
      },
      pretty,
    );
  }),
).pipe(Command.withDescription("Show commands and shared MCP and JSON schemas."));

const mcp = Command.make("mcp", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;

    if (json) return yield* invalid("Run mcp without --json.");

    const { stdio } = yield* Effect.tryPromise({
      try: () => import("../../scripts/stdio.ts"),
      catch: () => unavailable("Could not load MCP."),
    });

    return yield* stdio(
      (_, operation) =>
        request(profile, operation).pipe(Effect.map((data) => JSON.stringify(data))),
      false,
    ).pipe(
      Layer.launch,
      Effect.mapError(() => unavailable("Could not start MCP.")),
    );
  }),
).pipe(Command.withDescription("Serve Sidebar MCP on stdio."));

const hook = Command.make("hook", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;

    if (json) return yield* invalid("Run hook without --json.");

    const { hook } = yield* Effect.promise(() => import("./hook.ts"));
    yield* hook(profile);
  }),
).pipe(Command.withDescription("Check notices at UserPromptSubmit."));

const tui = Command.make("tui", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;

    if (json || !process.stdin.isTTY || !process.stdout.isTTY)
      return yield* invalid("Use tui in an interactive terminal without --json.");
    const info = yield* inspect(profile);

    const { show } = yield* Effect.tryPromise({
      try: () => import("./tui.ts"),
      catch: () => unavailable("OpenTUI could not load on this platform."),
    });

    yield* show(profile, info);
  }),
).pipe(Command.withDescription("Inspect connection status in this terminal."));

const commands = [onboard, list, status, agents, execute, mcp, hook, tui] as const;
const cli = root.pipe(Command.withSubcommands([...commands, schema]));

/** Preserve protocol-only stdout. JSON errors are single redacted documents on stderr. */
export function run(args: string[]) {
  const json = args.includes("--json") || args.includes("--json=true");

  const program = Command.runWith(cli, { version: packageJson.version, renderErrors: false })(
    args.map((arg) => (arg === "--json" ? "--json=true" : arg)),
  ).pipe(
    Effect.provide(
      CliConfig.layer({ builtIns: [GlobalFlag.Version, GlobalFlag.Help, GlobalFlag.Completions] }),
    ),
    Effect.catch((error) => {
      process.exitCode = 1;

      const failure =
        error instanceof ClientFailure
          ? error
          : invalid("Check the command and options with sidebar --help.");

      return Console.error(json ? JSON.stringify({ ok: false, error: failure }) : failure.message);
    }),
  );

  const selected = json
    ? program.pipe(
        Effect.provide(
          CliOutput.layerPresenter({
            present: (event) =>
              "reason" in event && event.reason === "Implicit" ? Effect.void : output(event),
          }),
        ),
      )
    : program;

  BunRuntime.runMain(selected.pipe(Effect.provide(BunServices.layer)), {
    disableErrorReporting: true,
  });
}
