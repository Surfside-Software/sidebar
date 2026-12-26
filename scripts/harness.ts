function quote(part: string) {
  if (process.platform === "win32") {
    if (/["%$`!]/.test(part))
      throw new Error("Choose a client directory without shell expansions.");

    return '"' + part.replaceAll("\\", "/") + '"';
  }

  return "'" + part.replaceAll("'", "'\\''") + "'";
}

export type Host = "codex" | "claude";

/** Pass MCP and the optional prompt hook only to this foreground work session. */
export function sessionSettings(
  host: Host,
  server: { command: string; args: string[] },
  hook: string[] | undefined,
) {
  const command = hook?.map(quote).join(" ");

  return host === "codex"
    ? [
        "-c",
        "mcp_servers.sidebar.command=" + JSON.stringify(server.command),
        "-c",
        "mcp_servers.sidebar.args=" + JSON.stringify(server.args),
        ...(!hook
          ? []
          : [
              "-c",
              'hooks.UserPromptSubmit=[{hooks=[{type="command",command=' +
                JSON.stringify(command) +
                ",timeout=3}]}]",
            ]),
      ]
    : [
        ...(!hook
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
}
