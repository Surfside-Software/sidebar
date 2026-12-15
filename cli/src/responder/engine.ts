import { Schema } from "effect";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { executable } from "../harness.ts";
import { failed, refused, Stopped } from "./draft.ts";
import { inference } from "./model.ts";
import type { Host } from "./policy.ts";

const fields = Schema.Record(Schema.String, Schema.Json);

const parse = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      id: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
      method: Schema.optionalKey(Schema.String),
      params: Schema.optionalKey(fields),
      result: Schema.optionalKey(fields),
      error: Schema.optionalKey(Schema.Json),
    }),
  ),
);

const text = Schema.decodeUnknownSync(
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String,
  }),
);

const update = Schema.decodeUnknownSync(
  Schema.Struct({
    sessionId: Schema.String,
    update: Schema.Struct({
      sessionUpdate: Schema.String,
      content: Schema.optionalKey(Schema.Json),
    }),
  }),
);

const initialized = Schema.is(
  Schema.Struct({ protocolVersion: Schema.Literal(1), agentCapabilities: fields }),
);

const session = Schema.decodeUnknownSync(
  Schema.Struct({ sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)) }),
);

const dockerSocket = () => {
  if (process.platform === "win32") return "npipe:////./pipe/docker_engine";
  const desktop = join(homedir(), ".docker", "run", "docker.sock");

  return (
    "unix://" +
    (process.platform === "darwin" && existsSync(desktop) ? desktop : "/var/run/docker.sock")
  );
};

/** Only a pinned, local, offline image can run a general-purpose harness. Never mount a project or home. */
function launch(host: Host, dir: string) {
  if (host.adapter === "local") {
    if (import.meta.env.SIDEBAR_COMPILED !== "native") throw refused();

    return { command: [process.execPath, "--local-acp-peer"], clean: [], cwd: dir };
  }

  const docker = executable("docker");

  if (!docker) throw failed();
  const name = "sidebar-" + crypto.randomUUID();
  const base = [docker.binary, "--host", dockerSocket(), "--config", dir];

  return {
    command: [
      ...base,
      "run",
      "--name",
      name,
      "--pull=never",
      "--rm",
      "--init",
      "--interactive",
      "--network=none",
      "--log-driver=none",
      "--no-healthcheck",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=1000:1000",
      "--workdir=/tmp",
      "--tmpfs=/tmp:rw,nosuid,nodev,mode=1777,size=256m",
      "--memory=1536m",
      "--pids-limit=192",
      "--cpus=2",
      "--entrypoint=/usr/local/bin/node",
      host.image,
      "/opt/sidebar/driver.ts",
      host.adapter,
      host.adapter === "t3" ? (host.providerModel ?? host.model) : host.model,
    ],
    clean: [...base, "rm", "--force", name],
    cwd: "/tmp/work",
  };
}

/** A hard bound on frames and the full turn also applies to untrusted peer output. */
async function* frames(output: ReadableStream<Uint8Array>) {
  const decode = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let total = 0;

  for await (const next of output) {
    total += next.length;

    if (total > 2097152) throw refused();
    pending += decode.decode(next, { stream: true });

    while (pending.includes("\n")) {
      const end = pending.indexOf("\n");
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);

      if (line.trim()) yield parse(line);
    }
  }
}

/** One fresh session, no load/resume, no fs/terminal, no MCP servers and no permission responses. */
export async function runHost(
  host: Host,
  signal: AbortSignal,
  prompt?: string,
  authorize?: () => Promise<void>,
) {
  if (!isAbsolute(tmpdir())) throw refused();
  const dir = await mkdtemp(join(tmpdir(), "sidebar-"));

  const env = {
    HOME: dir,
    USERPROFILE: dir,
    PATH: "",
    SystemRoot: process.env.SystemRoot,
    TMPDIR: dir,
    TEMP: dir,
    TMP: dir,
  };

  try {
    signal.throwIfAborted();
    const { command, clean, cwd } = launch(host, dir);

    const child = Bun.spawn(command, {
      cwd: dir,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });

    const send = async <A extends object>(input: A) => {
      await child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...input }) + "\n");

      return child.stdin.flush();
    };

    let sessionId = "";
    let output = "";
    const reader = frames(child.stdout);
    const infer = inference(host, signal);
    let completed = false;

    const stop = () => {
      if (child.exitCode !== null) return;

      if (sessionId && host.adapter !== "t3") {
        try {
          void Promise.resolve(
            child.stdin.write(
              JSON.stringify({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }) +
                "\n",
            ),
          ).catch(() => undefined);
        } catch {
          // A closed peer still needs process cleanup.
        }
      }

      child.kill("SIGKILL");
    };

    signal.addEventListener("abort", stop, { once: true });

    async function rpc(id: number, method: string, params: typeof fields.Type) {
      signal.throwIfAborted();
      await send({ id, method, params });

      while (true) {
        const { value, done } = await reader.next();
        signal.throwIfAborted();

        if (done) throw failed();

        if (value.error !== undefined) throw refused();

        if (
          value.method === "_sidebar/inference" &&
          value.id === "inference" &&
          value.params &&
          prompt &&
          (method === "session/prompt" || method === "_sidebar/draft")
        ) {
          if (!authorize) throw refused();
          await authorize();
          const body = await infer(prompt);
          completed = true;
          await send({ id: value.id, result: { body } });
          continue;
        }

        if (
          value.id === undefined &&
          value.method &&
          ["auth/status_update", "_auth/status_update", "quota/status_update"].includes(
            value.method,
          )
        )
          continue;

        if (value.method === "session/update" && value.id === undefined && host.adapter !== "t3") {
          const notice = update(value.params);

          if (sessionId && notice.sessionId !== sessionId) throw refused();
          const change = notice.update;

          if (change.sessionUpdate === "agent_message_chunk") {
            if (method !== "session/prompt") throw refused();

            if (!completed) continue;
            output += text(change.content).text;

            if (output.length > 16384) throw refused();
          } else if (
            ![
              "agent_thought_chunk",
              "plan",
              "available_commands_update",
              "current_mode_update",
              "config_option_update",
              "session_info_update",
              "usage_update",
              "user_message_chunk",
            ].includes(change.sessionUpdate)
          )
            throw refused();
          continue;
        }

        if (value.method || value.id !== id || !value.result) throw refused();

        return value.result;
      }
    }

    try {
      if (host.adapter === "t3") {
        const ready = await rpc(1, "_sidebar/probe", {});

        if (ready.isolated !== true) throw refused();

        if (!prompt) return "";
        const result = await rpc(2, "_sidebar/draft", { prompt });

        if (!completed || !Schema.is(Schema.String)(result.text) || result.text.length > 16384)
          throw refused();

        return result.text;
      }

      const init = await rpc(1, "initialize", {
        protocolVersion: 1,
        clientInfo: { name: "sidebar", version: "1" },
        clientCapabilities: {},
      });

      if (!initialized(init)) throw refused();
      sessionId = session(await rpc(2, "session/new", { cwd, mcpServers: [] })).sessionId;

      if (!prompt) return "";

      const result = await rpc(3, "session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: prompt }],
      });

      if (!completed || result.stopReason !== "end_turn" || !output) throw refused();

      return output;
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
      await child.exited;

      if (clean.length) {
        const cleanup = Bun.spawn(clean, {
          env,
          cwd: dir,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          signal: AbortSignal.timeout(3000),
        });

        await cleanup.exited;
      }
    }
  } catch (error) {
    if (error instanceof Stopped) throw error;
    throw failed();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
