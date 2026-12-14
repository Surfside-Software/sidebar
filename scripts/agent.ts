import { existsSync } from "node:fs";
import { profileFile } from "./grant.ts";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Keep both the MCP server and the prompt hook scoped to this client invocation.
const host = process.argv[2];
const mcp = fileURLToPath(new URL("./mcp.ts", import.meta.url));
const hook = fileURLToPath(new URL("./notice.ts", import.meta.url));
const quote = (part: string) => "'" + part.replaceAll("'", "'\\''") + "'";

if (host !== "codex" && host !== "claude") {
  process.exitCode = 1;
} else {
  const profile = host === "codex" ? "Codex" : "Claude Code";
  const pilot = process.argv[3] === "--pilot";
  const name = process.argv[4] ?? "";

  if (pilot && !/^[a-zA-Z0-9_-]{1,48}$/.test(name)) {
    console.error("Supply a short profile name after --pilot.");
    process.exit(1);
  }

  if (pilot && !existsSync(profileFile(name))) {
    const pairing = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./pair.ts", import.meta.url)), name],
      { stdio: "inherit" },
    );

    if (pairing.status !== 0) process.exit(1);
  }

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
          "-c",
          'hooks.UserPromptSubmit=[{hooks=[{type="command",command=' +
            JSON.stringify(command) +
            ",timeout=2}]}]",
        ]
      : [
          "--settings",
          JSON.stringify({
            hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command, timeout: 2 }] }] },
          }),
          "--mcp-config",
          JSON.stringify({ mcpServers: { sidebar: server } }),
        ];

  const child = spawn(host, [...settings, ...process.argv.slice(pilot ? 5 : 3)], {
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
