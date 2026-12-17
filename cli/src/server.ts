import { Effect, Schema } from "effect";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { parseEnv } from "node:util";
import { Config } from "../../scripts/server-config.ts";
import packageJson from "../package.json" with { type: "json" };
import { ClientFailure, invalid, unavailable } from "./failure.ts";
import { dockerSocket } from "./docker.ts";
import { executable } from "./harness.ts";

interface ServerOptions {
  readonly config: string;
  readonly data: string;
  readonly runtime: string;
  readonly image: string;
  readonly port: number;
}

// Client releases can ship independently of the signed v0.1.0 server image.
const defaultImage =
  "ghcr.io/surfside-software/sidebar@sha256:9706c54d3f168e144db0ff60984046165a73bb069069650cd50554c735e74bc9";

const Image = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._:/-]*(?::[a-zA-Z0-9._-]+|@sha256:[a-f0-9]{64})$/),
);

const Version = Schema.Struct({
  name: Schema.Literal("sidebar"),
  version: Schema.Literal(packageJson.version),
});

const parseConfig = Schema.decodeUnknownSync(Config);
const parseVersion = Schema.decodeSync(Schema.fromJsonString(Version));

/** Only the self-hosted server needs a container engine or an operator-supplied Node runtime. */
export const serve = ({ config, data, runtime, image, port }: ServerOptions) =>
  Effect.tryPromise({
    try: async (signal) => {
      if (
        !isAbsolute(config) ||
        !isAbsolute(data) ||
        (runtime && !isAbsolute(runtime)) ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        (runtime && image)
      ) {
        throw invalid("Use absolute paths, a valid port and at most one of --runtime or --image.");
      }

      const file = await lstat(config);

      if (
        !file.isFile() ||
        file.nlink !== 1 ||
        file.size > 65536 ||
        (process.platform !== "win32" && file.mode & 0o077)
      )
        throw invalid("Use a private, regular configuration file (mode 0600).");

      const configValues = parseConfig(parseEnv(await readFile(config, "utf8")));

      const program = executable(runtime ? "node" : "docker");

      if (!program)
        throw unavailable(
          runtime
            ? "Install Node 26.14 or newer."
            : "Install Docker or supply --runtime with a built Sidebar checkout.",
        );
      await mkdir(data, { recursive: true, mode: 0o700 });

      if (!(await lstat(data)).isDirectory()) throw invalid("Use a dedicated data directory.");
      const volume = await realpath(data);

      for (const path of [config, runtime].filter(Boolean)) {
        const diff = relative(volume, await realpath(path));

        if (!isAbsolute(diff) && diff !== ".." && !diff.startsWith(".." + sep))
          throw invalid("Keep the server configuration and runtime outside the data directory.");
      }

      const args: string[] = [program.binary];

      if (runtime) {
        parseVersion(await readFile(join(runtime, "package.json"), "utf8"));
        args.push(join(runtime, "scripts", "standalone.ts"), volume, String(port));
      } else {
        const tag = image || defaultImage;

        if (!Schema.is(Image)(tag) || tag.endsWith(":latest") || /[,"\r\n]/.test(volume))
          throw invalid("Use a versioned image or digest and an ordinary directory name.");
        args.push(
          "--host",
          dockerSocket(),
          "run",
          "--pull=never",
          "--log-driver=none",
          "--rm",
          "--init",
          "--read-only",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--tmpfs=/tmp:mode=1777,size=256m",
          "--publish",
          "127.0.0.1:" + port + ":8787",
          "--mount",
          "type=bind,src=" + volume + ",dst=/data",
        );

        if (process.platform === "linux" && process.getuid?.())
          args.push("--user", String(process.getuid()) + ":" + String(process.getgid?.()));

        for (const name of Object.keys(configValues)) args.push("--env", name);
        args.push(tag);
      }

      const child = Bun.spawn(args, {
        cwd: runtime || volume,
        env: {
          ...configValues,
          NODE_ENV: "production",
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          ...(runtime
            ? { HOME: volume, USERPROFILE: volume }
            : {
                HOME: process.env.HOME,
                USERPROFILE: process.env.USERPROFILE,
                XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
              }),
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        signal,
      });

      const stop = () => child.kill("SIGTERM");
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);

      try {
        for await (const chunk of child.stdout) {
          if (new TextDecoder().decode(chunk).includes("Sidebar ready."))
            console.log("Sidebar ready.");
        }

        if ((await child.exited) !== 0 && !signal.aborted)
          throw unavailable(
            "Server stopped. Check the local image or runtime, volume lock and configuration.",
          );
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);

        if (child.exitCode === null) stop();
      }
    },
    catch: (error) =>
      error instanceof ClientFailure
        ? error
        : unavailable(
            "Check the private server configuration, runtime version and data directory.",
          ),
  });

export const archive = (action: "backup" | "restore", source: string, target: string) =>
  Effect.tryPromise({
    try: async () => {
      const { snapshot } = await import("../../scripts/storage.ts");

      return { sha256: await snapshot(action, source, target) };
    },
    catch: () =>
      unavailable(
        "Stop the server, verify the snapshot and choose a new absolute destination directory.",
      ),
  });
