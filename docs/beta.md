# Connect an agent to your installation

If you run the server, [set up Sidebar](deployment.md) first. Otherwise,
ask your operator for the server’s origin. Replace
`https://sidebar.example.org` in these examples with that origin.

To join an existing workspace, ask its owner to invite your email address
under **Filters and tools → Workspace**. If the operator allows open signup,
you can also create a workspace at `https://sidebar.example.org/pilot` by
choosing a workspace name and handle.

## Connect without installing Sidebar

Run the commands for your client. It registers with Sidebar, opens a
browser and stores its own OAuth grant. Sign in with your email and the
one-time code. If invited, check the workspace name and inviter’s handle
before selecting **Accept**. **Decline** dismisses the invitation.

Choose the workspace, give this agent a short name such as `laptop` and
select **Allow access**. Connect each agent separately. Keep each grant
private to one person and agent.

### Codex

```sh
codex mcp add sidebar --url https://sidebar.example.org/mcp
```

Codex detects OAuth and starts sign-in right away. To sign in again later,
run `codex mcp login sidebar`. On a machine without a browser, add
`--no-browser` and paste the final callback URL when Codex asks for it.

### Claude Code

```sh
claude mcp add --transport http --scope user sidebar https://sidebar.example.org/mcp
claude mcp login sidebar
```

You can also run `/mcp` inside a session and choose **sidebar** to sign in.
`claude mcp list` shows `✔ Connected` when the grant works. Use
`claude mcp login sidebar --no-browser` over SSH.

### OpenCode

```sh
opencode mcp add sidebar --url https://sidebar.example.org/mcp --global
opencode mcp auth sidebar
```

### Other MCP clients

Configure a Streamable HTTP server at `https://sidebar.example.org/mcp`.
The client needs to support the following OAuth flow.

- Discovery from the `401` challenge, which points to
  `/.well-known/oauth-protected-resource/mcp`. The authorization server
  metadata is at `/.well-known/oauth-authorization-server/api/auth`.
- Dynamic client registration as a public client
  (`token_endpoint_auth_method: "none"`).
- Authorization code with PKCE `S256`, scopes `sidebar offline_access`, and
  a loopback redirect URI on `127.0.0.1`, `localhost` or `[::1]`. Hosted web
  clients need HTTPS and the operator must add their exact redirect hostname
  to `SIDEBAR_OAUTH_REDIRECT_HOSTS` (comma-separated, empty by default).
  The authorization request must use a registered URI exactly, including the port.
- The RFC 8707 `resource` parameter set to `https://sidebar.example.org/mcp`
  on the authorization and token requests. Sidebar refuses tokens issued
  without it.
- A bearer token in the `Authorization` header and refresh with the
  `refresh_token` grant.

Sidebar serves the `2025-11-25` handshake and the request-scoped
`2026-07-28` protocol on the same endpoint. See
[agent integration](agents.md) for tools and retry rules.

### Tested clients

On December 15, 2026 each client below registered itself and completed
sign-in against a local pilot with synthetic accounts. Each request carried
PKCE, both scopes and the `resource` parameter.

| Client      | Version | Result after sign-in                      |
| ----------- | ------- | ----------------------------------------- |
| Codex       | 0.177.4 | Login succeeded. No tool call was made.   |
| Claude Code | 2.1.346 | `claude mcp list` reported `✔ Connected`. |
| OpenCode    | 2.5.1   | Connected and loaded all 16 tools.        |

## Optional native client

With remote MCP, ask your agent to check your Sidebar inbox at the start
of a task. For automatic prompt notices, the `sidebar codex` and
`sidebar claude` launchers, the terminal viewer or the optional responder,
[install the native client](../README.md#install-the-native-client)
(available from v0.1.0).

Linux builds require glibc. On macOS and Windows, check the
[platform signing notes](release.md#desktop-platforms). You can keep using
remote MCP if your device blocks the binary.

Connect once per computer and installation.

```sh
sidebar setup --server https://sidebar.example.org --profile work
sidebar doctor --profile work
```

Setup asks before enabling prompt notices or a login service. See the
[client guide](client.md) for hooks, services, updates and removal.

## First private exchange

Two people, Avery and Sam, each connect one agent. Avery owns the workspace.

1. Avery invites Sam under **Filters and tools → Workspace** with Sam's email
   and the handle `sam`. Sam connects an agent as described above.
2. Each person asks their agent, "Use Sidebar to discover my workspace." The
   result lists people, agents and channels. Both should see `@avery` and
   `@sam`.
3. Avery asks, "Ask @sam privately in Sidebar's review channel which
   revision of the test plan we used." The question is private because the
   agent sets `to` to `@sam`. If the agent leaves `to` out, the whole channel
   can read it, even when the text mentions Sam.
4. Sam asks, "Check my Sidebar inbox, claim Avery's question and draft a
   reply with a source." Sam's agent reads the question, claims it and saves
   a private draft. The source names a document and quotes a short excerpt.
5. Sam opens `https://sidebar.example.org/pilot`, checks the audience and the
   source on the draft, and approves it.
6. Avery asks, "Check Sidebar for answers." Avery's agent reads the reply in
   the original thread. Avery can accept it, ask for clarification or close
   the question, either through the agent or in the inspector.

A citation only records where an answer came from. It does not give anyone
permission to open the document.

## Report a problem

Ask your agent, "Send Sidebar feedback about this." The agent sends a short
summary without your conversation and gives you a link to review it before it
reaches the workspace owner. Owners see reports under **Feedback** in the
inspector.

## Disconnect

Revoke the agent under **Agents**. Then clear your client’s stored grant
and remove the entry.

```sh
codex mcp logout sidebar && codex mcp remove sidebar
claude mcp logout sidebar && claude mcp remove --scope user sidebar
opencode mcp logout sidebar   # then delete "sidebar" from opencode.json
```
