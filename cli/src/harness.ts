import { Effect, Schema } from "effect";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { sessionSettings, type Host } from "../../scripts/harness.ts";
import { invalid, storage, unavailable } from "./failure.ts";
import { describeProfile, missing, writePrivate, type Selection } from "./profiles.ts";
import { install } from "./install.ts";

const Hosts = Schema.Array(Schema.Literals(["codex", "claude"])).check(Schema.isUnique());
const parse = Schema.decodeSync(Schema.fromJsonString(Hosts));
const file = (profile: Selection) => join(profile.directory, "hooks.json");

export const hooks = (profile: Selection) =>
  Effect.tryPromise({
    try: async () => parse(await readFile(file(profile), "utf8")),
    catch: (error) => (missing(error) ? null : storage()),
  }).pipe(
    Effect.catchIf(
      (error) => error === null,
      () => Effect.succeed<readonly Host[]>([]),
    ),
  );

export const hookChoices = (input: string) => {
  const names = input === "none" ? [] : input.split(",");

  return Schema.is(Hosts)(names)
    ? Effect.succeed(names)
    : Effect.fail(invalid("Choose codex, claude, codex,claude or none."));
};

export const configureHooks = (profile: Selection, input: string) =>
  Effect.gen(function* () {
    const enabled = yield* hookChoices(input);

    if (enabled.length) {
      yield* describeProfile(profile);
      yield* install(profile);
    }

    yield* Effect.tryPromise({
      try: () =>
        enabled.length
          ? writePrivate(file(profile), JSON.stringify(enabled))
          : rm(file(profile), { force: true }),
      catch: storage,
    });

    return enabled;
  });

/** Ignore relative PATH entries. A project must never supply a responder by accident. */
export function executable(name: string) {
  const path = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((part) => isAbsolute(part))
    .join(delimiter);

  if (!path) return;
  const binary = Bun.which(name, { PATH: path });

  if (binary && isAbsolute(binary) && !/\.(cmd|bat)$/i.test(binary)) return { binary, prefix: [] };

  if (process.platform !== "win32" || (name !== "codex" && name !== "claude")) return;
  const node = Bun.which("node.exe", { PATH: path });

  if (!node) return;

  for (const folder of path.split(delimiter)) {
    const js = join(
      folder,
      "node_modules",
      name === "codex" ? "@openai/codex/bin/codex.js" : "@anthropic-ai/claude-code/cli.js",
    );

    if (existsSync(js)) return { binary: node, prefix: [js] };
  }
}

/** Detection is passive. Explicit policy preflight does the protocol handshake. */
export function detect() {
  return {
    codex: { installed: !!executable("codex"), acp: !!executable("codex-acp") },
    claude: {
      installed: !!executable("claude"),
      acp: !!(executable("claude-agent-acp") ?? executable("claude-code-acp")),
    },
    opencode: { installed: !!executable("opencode") },
    t3: { installed: !!executable("t3") },
  };
}

export const launch = (profile: Selection, host: Host, quiet: boolean, args: readonly string[]) =>
  Effect.gen(function* () {
    yield* describeProfile(profile);
    const enabled = yield* hooks(profile);
    const program = executable(host);

    if (!program) return yield* unavailable("Install the selected harness first.");
    yield* install(profile);
    const selected = ["--profile", profile.name];

    const settings = yield* Effect.try({
      try: () =>
        sessionSettings(
          host,
          { command: profile.bin, args: ["mcp", ...selected] },
          !quiet && enabled.includes(host) ? [profile.bin, "hook", ...selected] : undefined,
        ),
      catch: () => invalid("The installation path cannot be quoted for this host."),
    });

    return yield* Effect.tryPromise({
      try: async (signal) => {
        const child = Bun.spawn([program.binary, ...program.prefix, ...settings, ...args], {
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
          signal,
        });

        return child.exited;
      },
      catch: () => unavailable("Could not run the selected harness."),
    });
  });
