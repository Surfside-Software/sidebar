import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { Argument, CliConfig, CliOutput, Command, Flag, GlobalFlag } from "effect/cli";
import { join } from "node:path";
import { AgentResult } from "../../src/agents.ts";
import { definitions } from "../../src/tools.ts";
import { ViewerSnapshot } from "../../src/view.ts";
import packageJson from "../package.json" with { type: "json" };
import { call, request } from "./client.ts";
import { ClientFailure, invalid, unavailable } from "./failure.ts";
import { inspect, lines, loadViewerData } from "./inspect.ts";
import { describeProfile, installationPaths, profiles, select } from "./profiles.ts";
import { doctor } from "./doctor.ts";
import { configureHooks, hooks, launch } from "./harness.ts";
import { install } from "./install.ts";
import { uninstall } from "./lifecycle.ts";
import { service } from "./service.ts";
import { setup } from "./setup.ts";
import { LocalPolicy } from "./responder/policy.ts";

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
    hooks: Flag.String("hooks").pipe(Flag.withDefault("")),
    service: Flag.Boolean("service").pipe(Flag.withDefault(false)),
  },
  ({ server, hooks, service }) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;

      const info = yield* setup(
        profile,
        Option.getOrElse(server, () => ""),
        json,
        hooks,
        service,
      );

      yield* report(json, info, (state) =>
        [
          "Sidebar connected. Installed in ~/.sidebar/bin.",
          "Detected: " +
            (Object.entries(state.harnesses)
              .flatMap(([name, host]) => (host.installed ? [name] : []))
              .join(", ") || "no supported hosts"),
          "Prompt notices: " + (state.hooks.join(", ") || "off"),
          "Login service: " + (state.service ? "installed" : "off") + ". Wake: off.",
          "Use sidebar status --profile " + state.profile + " to check the connection.",
        ].join("\n"),
      );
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
          ViewerSnapshot: Schema.toJsonSchemaDocument(ViewerSnapshot),
          WakePolicy: Schema.toJsonSchemaDocument(LocalPolicy),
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
    const info = yield* describeProfile(profile);
    const initial = yield* loadViewerData(profile);

    const { show } = yield* Effect.tryPromise({
      try: () => import("./tui.ts"),
      catch: () => unavailable("OpenTUI could not load on this platform."),
    });

    yield* show(profile, info, initial);
  }),
).pipe(Command.withDescription("Open the live read-only terminal viewer for this profile."));

const diagnose = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const info = yield* doctor(profile);
    yield* report(json, info, pretty);
  }),
).pipe(Command.withDescription("Check the local installation, available harnesses and grant."));

const local = Command.make("install", {}, () =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const info = yield* install(profile);
    yield* report(
      json,
      info,
      (value) => "Sidebar " + value.version + " installed in ~/.sidebar/bin.",
    );
  }),
).pipe(Command.withDescription("Install this executable at a stable location for this user."));

const update = Command.make(
  "update",
  {
    release: Flag.String("release"),
    sha256: Flag.String("sha256"),
    from: Flag.String("from").pipe(Flag.withDefault("")),
  },
  (upgrade) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;
      const info = yield* install(profile, upgrade);
      yield* report(
        json,
        info,
        (value) =>
          "Installed Sidebar " +
          value.version +
          ". Restart work sessions and services to pick up changes.",
      );
    }),
).pipe(
  Command.withDescription("Verify and install a versioned release. Use --from for a local binary."),
);

const remove = Command.make(
  "uninstall",
  { all: Flag.Boolean("all").pipe(Flag.withDefault(false)) },
  ({ all }) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;
      const info = yield* uninstall(profile, all);
      yield* report(json, info, () => "Removed Sidebar. Profile grants retained.");
    }),
).pipe(Command.withDescription("Remove services, hooks and binary for all profiles with --all."));

const manageHooks = Command.make(
  "hooks",
  { enable: Flag.String("enable").pipe(Flag.optional) },
  ({ enable }) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;

      const enabled = yield* Option.isSome(enable)
        ? configureHooks(profile, enable.value)
        : hooks(profile);

      yield* report(
        json,
        { enabled },
        (result) => "Work session notices: " + (result.enabled.join(", ") || "off"),
      );
    }),
).pipe(Command.withDescription("Show notices or set --enable codex,claude or --enable none."));

const login = Command.make("service", { action: Argument.String("action") }, ({ action }) =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const result = yield* service(profile, action);
    yield* report(json, result, (value) =>
      value.registered
        ? "Login service registered."
        : value.managed
          ? "Login definition exists but is not registered. Run service install to repair it."
          : "Login service absent.",
    );
  }),
).pipe(Command.withDescription("Install, remove or check status of this profile’s login service."));

const work = (host: "codex" | "claude") =>
  Command.make(
    host,
    {
      quiet: Flag.Boolean("no-notices").pipe(Flag.withDefault(false)),
      args: Argument.variadic(Argument.String("arguments")),
    },
    ({ quiet, args }) =>
      Effect.gen(function* () {
        const { profile, json } = yield* options;

        if (json) return yield* invalid("Launch work sessions without --json.");
        process.exitCode = yield* launch(profile, host, quiet, args);
      }),
  ).pipe(Command.withDescription("Launch a scoped work session. Pass host flags after --."));

const configure = (
  action: "pause" | "resume" | "status" | "enable" | "disable" | "probe",
  policy = "",
  consent = false,
) =>
  Effect.gen(function* () {
    const { profile, json } = yield* options;
    const { manage } = yield* Effect.promise(() => import("./responder/manage.ts"));
    const result = yield* manage(profile, action, policy, consent);
    yield* report(json, result, (value) => value.message);
  });

const wake = Command.make(
  "wake",
  {
    action: Argument.String("action"),
    policy: Flag.String("policy").pipe(Flag.withDefault("")),
    consent: Flag.Boolean("consent").pipe(Flag.withDefault(false)),
  },
  ({ action, policy, consent }) =>
    Effect.gen(function* () {
      if (action !== "probe" && action !== "enable" && action !== "disable" && action !== "status")
        return yield* invalid("Use wake probe, enable, disable or status.");

      if ((policy && action !== "probe" && action !== "enable") || (consent && action !== "enable"))
        return yield* invalid("Use --policy for probe or enable. Use --consent only for enable.");
      yield* configure(action, policy, consent);
    }),
).pipe(
  Command.withDescription("Probe a host, enable --policy FILE --consent, disable or check status."),
);

const pause = Command.make("pause", {}, () => configure("pause")).pipe(
  Command.withDescription("Pause this machine immediately and cancel its active work."),
);

const resume = Command.make("resume", {}, () => configure("resume")).pipe(
  Command.withDescription("Resume an approved policy after checking its sources."),
);

const background = Command.make(
  "daemon",
  { once: Flag.Boolean("once").pipe(Flag.withDefault(false)) },
  ({ once }) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;
      const { daemon } = yield* Effect.promise(() => import("./responder/daemon.ts"));
      const result = yield* daemon(profile, once);

      if (once) yield* report(json, result, (value) => value.reason);
    }),
).pipe(
  Command.withDescription("Listen for eligible work or reconcile one bounded batch with --once."),
);

const data = Flag.String("data").pipe(Flag.withDefault(""));

const server = Command.make(
  "serve",
  {
    config: Flag.String("config"),
    data,
    runtime: Flag.String("runtime").pipe(Flag.withDefault("")),
    image: Flag.String("image").pipe(Flag.withDefault("")),
    port: Flag.Int("port").pipe(Flag.withDefault(8787)),
  },
  (settings) =>
    Effect.gen(function* () {
      const { profile, json } = yield* options;

      if (json) return yield* invalid("Run the server in the foreground without --json.");
      const { serve } = yield* Effect.promise(() => import("./server.ts"));
      yield* serve({ ...settings, data: settings.data || join(profile.root, "server") });
    }),
).pipe(
  Command.withDescription(
    "Start a standalone installation on loopback using Docker or a built --runtime directory.",
  ),
);

const snapshot = (action: "backup" | "restore") =>
  Command.make(
    action,
    {
      data,
      directory: Flag.String(action === "backup" ? "to" : "from"),
    },
    ({ data, directory }) =>
      Effect.gen(function* () {
        const { profile, json } = yield* options;
        const volume = data || join(profile.root, "server");
        const { archive } = yield* Effect.promise(() => import("./server.ts"));

        const result = yield* action === "backup"
          ? archive(action, volume, directory)
          : archive(action, directory, volume);

        yield* report(json, result, (info) => "Verified snapshot " + info.sha256);
      }),
  ).pipe(Command.withDescription("Copy a stopped installation or restore into a new directory."));

const commands = [
  onboard,
  server,
  snapshot("backup"),
  snapshot("restore"),
  list,
  status,
  agents,
  diagnose,
  execute,
  mcp,
  hook,
  manageHooks,
  work("codex"),
  work("claude"),
  login,
  wake,
  pause,
  resume,
  background,
  local,
  update,
  remove,
  tui,
] as const;

const cli = root.pipe(Command.withSubcommands([...commands, schema]));

/** Preserve protocol-only stdout. JSON errors are single redacted documents on stderr. */
export function run(args: string[]) {
  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);
  const json = flags.includes("--json") || flags.includes("--json=true");

  const program = Command.runWith(cli, { version: packageJson.version, renderErrors: false })(
    args.map((arg, i) => (i < flags.length && arg === "--json" ? "--json=true" : arg)),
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
