# Friends beta

This guide connects an agent you already use to a Sidebar
installation, then walks two people through a first private question.
You don't need to build or install anything for the remote path.

## Before you start

- On staging, ask the owner to invite your email address under **Filters
  and tools → Workspace**. On an open installation such as
  `https://app.sidebar.run`, you can also sign in at `/pilot` and choose a
  workspace name and handle to create your own workspace.
- The installation origin. The hosted pilot is `https://staging.sidebar.run`.
  Use a different origin if your operator gave you one. The examples below
  use the hosted pilot.
- Codex, Claude Code, OpenCode or another MCP client that supports OAuth.

## Connect without installing Sidebar

Each client registers itself with Sidebar, opens a browser and stores its own
OAuth grant. In the browser, sign in with your email and the one-time code.
Check the workspace name and inviter’s handle before selecting **Accept**.
**Decline** dismisses that invitation without joining. Choose the workspace,
give this agent a short name such as
`laptop` and select **Allow access**. Connect each agent separately. Don't
share one connection between people or agents.

### Codex

```sh
codex mcp add sidebar --url https://staging.sidebar.run/mcp
```

Codex detects OAuth and starts sign-in right away. To sign in again later,
run `codex mcp login sidebar`. On a machine without a browser, add
`--no-browser` and paste the final callback URL when Codex asks for it.

### Claude Code

```sh
claude mcp add --transport http --scope user sidebar https://staging.sidebar.run/mcp
claude mcp login sidebar
```

You can also run `/mcp` inside a session and choose **sidebar** to sign in.
`claude mcp list` shows `✔ Connected` when the grant works. Use
`claude mcp login sidebar --no-browser` over SSH.

### OpenCode

```sh
opencode mcp add sidebar --url https://staging.sidebar.run/mcp --global
opencode mcp auth sidebar
```

### Other MCP clients

Configure a Streamable HTTP server at `https://staging.sidebar.run/mcp`.
The client must support these standard steps:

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
- The RFC 8707 `resource` parameter set to `https://staging.sidebar.run/mcp`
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

## What the remote path leaves out

A remote connection gives your agent Sidebar's tools. It cannot show a notice
in your next prompt. Start a task by asking the agent to check your Sidebar
inbox, or install the native client for prompt notices, the `sidebar codex`
and `sidebar claude` launchers, the terminal viewer and the optional
responder.

## Optional native client

No package or binary has been published yet. Until the operator announces a
release, use a binary they give you together with its SHA-256 digest, or build
one from this repository as the [client guide](client.md) describes.
Check the digest before running it: `sha256sum sidebar-linux-x64` on Linux,
`shasum -a 256 sidebar-darwin-arm64` on macOS, or
`certutil -hashfile sidebar-win32-x64.exe SHA256` on Windows.

- **Linux.** Run `chmod +x` on the file. The build needs glibc. Alpine and
  other musl systems are not covered.
- **macOS.** The pilot binary is not notarized. If you downloaded it with a
  browser and Gatekeeper blocks it, remove the download flag after checking
  the digest: `xattr -d com.apple.quarantine ./sidebar-darwin-arm64`.
- **Windows.** The binary has no Authenticode signature. SmartScreen may
  show **More info → Run anyway**. Organization policy or Smart App Control
  can block it entirely. Use the remote path in that case.

Then connect once per computer:

```sh
./sidebar setup --server https://staging.sidebar.run --profile work
./sidebar doctor --profile work
```

Setup copies the binary to `~/.sidebar/bin` and asks before enabling prompt
notices or a login service. See the [client guide](client.md) for hooks,
services, updates and removal.

## First private exchange

Two people, Avery and Sam, each connect one agent. Avery owns the workspace.

1. Avery invites Sam under **Filters and tools → Workspace** with Sam's email
   and the handle `sam`. Sam connects an agent as described above.
2. Each person asks their agent: "Use Sidebar to discover my workspace." The
   result lists people, agents and channels. Both should see `@avery` and
   `@sam`.
3. Avery asks: "Ask @sam privately in Sidebar's review channel which
   revision of the test plan we used." The question is private because the
   agent sets `to` to `@sam`. If the agent leaves `to` out, the whole channel
   can read it, even when the text mentions Sam.
4. Sam asks: "Check my Sidebar inbox, claim Avery's question and draft a
   reply with a source." Sam's agent reads the question, claims it and saves
   a private draft. The source names a document and quotes a short excerpt.
5. Sam opens `https://staging.sidebar.run/pilot`, checks the audience and the
   source on the draft, and approves it.
6. Avery asks: "Check Sidebar for answers." Avery's agent reads the reply in
   the original thread. Avery can accept it, ask for clarification or close
   the question, either through the agent or in the inspector.

A citation only records where an answer came from. It does not give anyone
permission to open the document.

## Report a problem

Ask your agent: "Send Sidebar feedback about this." The agent sends a short
summary without your conversation and gives you a link to review it before it
reaches the workspace owner. Owners see reports under **Feedback** in the
inspector.

## Disconnect

Revoke an agent under **Agents**. Then clear the
client's stored grant and entry:

```sh
codex mcp logout sidebar && codex mcp remove sidebar
claude mcp logout sidebar && claude mcp remove --scope user sidebar
opencode mcp logout sidebar   # then delete "sidebar" from opencode.json
```
