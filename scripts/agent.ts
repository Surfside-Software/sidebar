import { existsSync } from "node:fs";
import { portable, profileFile } from "./grant.ts";
import { spawn, spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

// Keep both the MCP server and the prompt hook scoped to this client invocation.
const host = process.argv[2];

const script = (name: string) =>
  fileURLToPath(new URL("./" + name + (portable ? ".mjs" : ".ts"), import.meta.url));

const mcp = script("mcp");
const hook = script("notice");

function quote(part: string) {
  if (process.platform === "win32") {
    if (/["%$`!]/.test(part))
      throw new Error("Choose a client directory without shell expansions.");

    return '"' + part.replaceAll("\\", "/") + '"';
  }

  return "'" + part.replaceAll("'", "'\\''") + "'";
}

// npm installs a .cmd shim on Windows. Start its JS entry directly so prompts never pass through a shell.
function executable(host: "codex" | "claude") {
  if (process.platform === "win32") {
    for (const folder of (process.env.PATH ?? "").split(delimiter)) {
      const exe = join(folder, host + ".exe");

      if (existsSync(exe)) return { command: exe, prefix: [] };

      const file = join(
        folder,
        "node_modules",
        host === "codex" ? "@openai/codex/bin/codex.js" : "@anthropic-ai/claude-code/cli.js",
      );

      if (existsSync(file)) return { command: process.execPath, prefix: [file] };
    }
  }

  return { command: host, prefix: [] };
}

if (host === "connect") {
  const paired = spawnSync(process.execPath, [script("pair"), ...process.argv.slice(3)], {
    stdio: "inherit",
  });

  process.exitCode = paired.status ?? 1;
} else if (host !== "codex" && host !== "claude") {
  console.log(
    "node sidebar.mjs connect NAME [--origin https://host]\nnode sidebar.mjs codex|claude --pilot NAME [--no-notices] [client options]",
  );
  process.exitCode = host === "--help" ? 0 : 1;
} else {
  const profile = host === "codex" ? "Codex" : "Claude Code";
  const pilot = process.argv[3] === "--pilot";
  const name = process.argv[4] ?? "";

  if (portable && !pilot) {
    console.error("Use --pilot followed by your profile name.");
    process.exit(1);
  }

  if (pilot && !/^[a-zA-Z0-9_-]{1,48}$/.test(name)) {
    console.error("Supply a short profile name after --pilot.");
    process.exit(1);
  }

  if (pilot && !existsSync(profileFile(name))) {
    const pairing = spawnSync(process.execPath, [script("pair"), name], { stdio: "inherit" });

    if (pairing.status !== 0) process.exit(1);
  }

  const forwarded = process.argv.slice(pilot ? 5 : 3);
  const quiet = forwarded[0] === "--no-notices";

  if (quiet) forwarded.shift();
  const args = pilot ? [profile, "--pilot", name] : [profile];
  const command = [process.execPath, hook, ...args].map(quote).join(" ");
  const server = { command: process.execPath, args: [mcp, ...args] };

  const settings =
    host === "codex"
      ? [
          "-c",
          "mcp_servers.sidebar.command=" + JSON.stringify(server.command),
          "-c",
          "mcp_servers.sidebar.args=" + JSON.stringify(server.args),
          ...(quiet
            ? []
            : [
                "-c",
                'hooks.UserPromptSubmit=[{hooks=[{type="command",command=' +
                  JSON.stringify(command) +
                  ",timeout=3}]}]",
              ]),
        ]
      : [
          ...(quiet
            ? []
            : [
                "--settings",
                JSON.stringify({
                  hooks: {
                    UserPromptSubmit: [{ hooks: [{ type: "command", command, timeout: 3 }] }],
                  },
                }),
              ]),
          "--mcp-config",
          JSON.stringify({ mcpServers: { sidebar: server } }),
        ];

  const { command: binary, prefix } = executable(host);

  const child = spawn(binary, [...prefix, ...settings, ...forwarded], {
    stdio: "inherit",
  });

  child.on("error", () => {
    console.error("Could not start the selected agent client.");
    process.exitCode = 1;
  });

  child.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
