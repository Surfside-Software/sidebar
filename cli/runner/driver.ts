// This file runs inside an ephemeral, offline container. The parent owns the sole model connection.
import { Schema } from "effect";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";

if (
  import.meta.dirname !== "/opt/sidebar" ||
  !existsSync("/.dockerenv") ||
  process.getuid?.() !== 1000
)
  process.exit(1);

const adapter = Schema.decodeUnknownSync(
  Schema.Literals(["codex-acp", "claude-agent-acp", "opencode", "t3"]),
)(process.argv[2]);

const model = Schema.decodeUnknownSync(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,95}$/)),
)(process.argv[3]);

const cwd = "/tmp/work";
const home = "/tmp/home";
const t3 = "/opt/runtime/t3";
const data = "/tmp/service";
const server = "http://127.0.0.1:37919";
const PATH = "/opt/sidebar/node_modules/.bin:/usr/local/bin:/usr/bin:/bin";

const env = {
  PATH,
  HOME: home,
  TMPDIR: "/tmp/spool",
  CI: "true",
  GIT_CONFIG_NOSYSTEM: "1",
  T3CODE_HOME: data,
  CODEX_HOME: home + "/.codex",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  OPENCODE_CONFIG_CONTENT: JSON.stringify({
    enabled_providers: ["sidebar"],
    model: "sidebar/" + model,
    small_model: "sidebar/" + model,
    permission: { "*": "deny" },
    autoupdate: false,
    share: "disabled",
    provider: {
      sidebar: {
        npm: "@ai-sdk/openai-compatible",
        name: "Sidebar",
        options: { baseURL: server + "/v1", apiKey: "offline" },
        models: { [model]: { name: model, tool_call: false } },
      },
    },
  }),
  ANTHROPIC_BASE_URL: server,
  ANTHROPIC_AUTH_TOKEN: "offline",
  ANTHROPIC_MODEL: model,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
};

const json = Schema.Record(Schema.String, Schema.Json);
const decode = Schema.decodeSync(Schema.fromJsonString(json));
const outbound = (data: typeof json.Type) => process.stdout.write(JSON.stringify(data) + "\n");
const reply = (id: number, result: typeof json.Type) => outbound({ id, jsonrpc: "2.0", result });

function fail(): never {
  process.exit(1);
}

process.on("uncaughtException", fail);

process.on("unhandledRejection", fail);

setTimeout(fail, 250000).unref();

mkdirSync(cwd, { mode: 0o700 });

mkdirSync(env.TMPDIR, { mode: 0o700 });

mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });

writeFileSync(
  env.CODEX_HOME + "/config.toml",
  [
    'model = "' + model + '"',
    'model_provider = "sidebar"',
    'sandbox_mode = "read-only"',
    'approval_policy = "never"',
    'web_search = "disabled"',
    "check_for_update_on_startup = false",
    "[model_providers.sidebar]",
    'name = "Sidebar local"',
    'wire_api = "responses"',
    'base_url = "' + server + '/v1"',
    "requires_openai_auth = false",
    "request_max_retries = 0",
    "stream_max_retries = 0",
  ].join("\n"),
);

let requested = false;
let inFlight: ServerResponse | undefined;
let turn = false;
let original = "";

const message = Schema.Struct({
  role: Schema.Literal("user"),
  content: Schema.Union([
    Schema.String,
    Schema.Array(Schema.Struct({ text: Schema.optionalKey(Schema.String) })),
  ]),
});

const inputMessages = Schema.decodeUnknownSync(Schema.Array(Schema.Json));

/** Reject side requests such as title generation, compaction and token counting locally. */
function isTurn(params: typeof json.Type) {
  if (params.stream !== true || !original) return false;

  const users = inputMessages(params.messages ?? params.input).filter(Schema.is(message));

  if ((adapter === "opencode" || adapter === "claude-agent-acp") && users.length !== 1)
    return false;
  const last = users.at(-1)?.content;

  if (!last) return false;
  const text = Schema.is(Schema.String)(last) ? [last] : last.map((item) => item.text);

  return text.some((part) => (adapter === "t3" ? part?.includes(original) : part === original));
}

const route = {
  "claude-agent-acp": "/v1/messages",
  opencode: "/v1/chat/completions",
  "codex-acp": "/v1/responses",
  t3: "/v1/responses",
}[adapter];

async function forward(req: IncomingMessage, res: ServerResponse) {
  if (!turn || requested || req.method !== "POST" || req.url?.split("?")[0] !== route)
    return res.writeHead(404).end();
  let body = "";
  req.setEncoding("utf8");

  for await (const chunk of req) {
    body += chunk;

    if (body.length > 512000) fail();
  }

  const params = decode(body);

  if (requested || !isTurn(params)) return res.writeHead(404).end();
  requested = true;
  inFlight = res;
  outbound({ jsonrpc: "2.0", id: "inference", method: "_sidebar/inference", params: {} });
}

const relay = createServer((req, res) => {
  void forward(req, res).catch(fail);
});

relay.listen(37919, "127.0.0.1");

await once(relay, "listening");

function complete(frame: typeof json.Type) {
  const result = Schema.decodeUnknownSync(Schema.Struct({ body: Schema.String }))(frame.result);

  if (!inFlight) fail();
  inFlight.writeHead(200, { "content-type": "text/event-stream" });
  inFlight.end(result.body);
  inFlight = undefined;
}

function acp() {
  const child = spawn(adapter, adapter === "opencode" ? ["acp"] : [], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });

  child.once("exit", fail);
  createInterface({ input: child.stdout }).on("line", (line) => {
    const frame = decode(line);

    if (Schema.is(Schema.String)(frame.method) && frame.method.startsWith("_sidebar/")) fail();
    outbound(frame);
  });

  return (frame: typeof json.Type) => {
    if (frame.method === "session/prompt") {
      if (turn) fail();
      turn = true;
      original = Schema.decodeUnknownSync(
        Schema.Struct({
          prompt: Schema.Tuple([
            Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
          ]),
        }),
      )(frame.params).prompt[0].text;
    }

    child.stdin.write(JSON.stringify(frame) + "\n");
  };
}

/** A new T3 service, empty project and fresh thread per turn. No existing service, session or question is addressable. */
function isolatedT3() {
  const options = { env, cwd, stdio: "ignore" } as const;

  if (spawnSync("git", ["init", "-q"], options).status !== 0) fail();

  if (spawnSync("codex", ["--version"], options).status !== 0) fail();

  const service = spawn(
    t3,
    [
      "--base-dir",
      data,
      "--no-browser",
      "--host",
      "127.0.0.1",
      "--port",
      "37920",
      "--auto-bootstrap-project-from-cwd",
      cwd,
    ],
    options,
  );

  service.once("exit", fail);
  let ready = false;

  return async (frame: typeof json.Type) => {
    if (frame.method === "_sidebar/probe" && frame.id === 1 && !ready) {
      for (let count = 0; count < 100; count++) {
        const response = await fetch("http://127.0.0.1:37920/", { redirect: "error" }).catch(
          () => undefined,
        );

        if (response?.ok) {
          await response.body?.cancel();
          ready = true;
          reply(1, { isolated: true });

          return;
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      fail();
    }

    if (!ready || turn || frame.method !== "_sidebar/draft" || frame.id !== 2) fail();
    turn = true;

    const { prompt } = Schema.decodeUnknownSync(Schema.Struct({ prompt: Schema.String }))(
      frame.params,
    );

    const run = spawn(
      t3,
      [
        "thread",
        "start",
        cwd,
        "-",
        "--base-dir",
        data,
        "--provider",
        "codex",
        "--model",
        model,
        "--title",
        "Sidebar private draft",
        "--wait",
        "--json",
      ],
      { cwd, env, stdio: ["pipe", "pipe", "ignore"] },
    );

    original = prompt;
    run.stdin.end(prompt);

    let text = "";
    run.stdout.setEncoding("utf8").on("data", (value: string) => {
      text += value;

      if (text.length > 65536) fail();
    });

    await once(run, "close");

    // Exit 2 means human input or approval is needed. There is deliberately no continuation path.
    if (run.exitCode !== 0 || !requested) fail();

    const result = decode(text);

    if (result.status !== "completed" || result.error) fail();
    const answer = result.reply;

    if (!Schema.is(Schema.String)(answer)) fail();
    reply(2, { text: answer });
  };
}

const accept = adapter === "t3" ? isolatedT3() : acp();
const input = createInterface({ input: process.stdin });

input.on("close", () => process.exit(0));

input.on("line", (line) => {
  const frame = decode(line);

  if (frame.id === "inference") complete(frame);
  else accept(frame);
});
