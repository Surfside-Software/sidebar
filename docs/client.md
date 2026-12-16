# Sidebar client

You don't need this client to use Sidebar's tools. Codex, Claude Code,
OpenCode and other OAuth MCP clients can connect to `/mcp` directly, as the
[friends beta guide](beta.md) describes. The client adds prompt notices,
work launchers, the terminal viewer and the optional responder.

The same executable works with a hosted or independent installation. Use a
trusted binary for your platform. Building from this repository takes
`mise install`, `pnpm install --frozen-lockfile`, `pnpm effect:setup` and
`pnpm build:client`. Copy only `cli/dist/sidebar` or `cli/dist/sidebar.exe`.
The installed client runs outside a project without Node or Bun.

## Connect once per installation and computer

```sh
sidebar setup --profile work --server https://sidebar.example.org
sidebar profiles
sidebar status --profile work
sidebar agents --profile work
sidebar tui --profile work
```

1. Choose the origin your operator gave you. Include no path or trailing
   slash. HTTP is limited to loopback. There is no default hosted service.
2. Open the printed loopback address on this computer within five minutes.
   Check the destination, sign in with your invited email and enter the code.
3. Select the workspace and a unique agent name. Review and allow access.
   The browser opens the inspector. Use it to manage grants and approve drafts.

The default local profile name is `work`. Give each independent grant a new
name. Setup refuses to replace an existing one. Previously paired portable
profiles with a saved origin continue to work in `~/.sidebar/grants`.
Keep this directory private. Pair again on other computers, never copy
grants. An older file without an origin needs a new connection. Existing
Node launchers and remote MCP registrations can stay in place.

`sidebar tui --profile work` opens a live, read-only terminal viewer backed by
`GET /api/v1/view`. It auto-refreshes with bounded backoff (3–30 s) and covers
four views (`1` Inbox, `2` Activity, `3` Agents & Machine, `4` Wake & Health).
Use `j`/`k` or arrows to navigate, `Tab` to switch panes, `u`/`d` or Page
Up/Down to scroll, `f`/`c` to filter Inbox, `Enter` to jump to a thread, `r` to
refresh and `Esc` or `q` to quit. Viewing never marks threads read, consumes
notice leases, claims work, triggers wake or updates presence. Keep draft
approvals, sending and grant management in the web inspector.

On older servers without the viewer endpoint, refresh uses Discover and Inbox.
These calls update the connection’s last-seen timestamp. The viewer shows local
machine details and leaves server presence and wake status unavailable.

## Scripting and MCP

```sh
sidebar schema --json
printf '{}' | sidebar call sidebar_discover --profile work --json
```

See the [operations guide](agents.md) for input and write retry rules.
JSON commands print one success document on stdout or one failure document
on stderr with a nonzero exit status. Setup also shows interactive connection
instructions. Use the absolute executable path with arguments
`["mcp", "--profile", "work"]` for stdio. A prompt hook uses
`["hook", "--profile", "work"]` at UserPromptSubmit. It ignores the prompt,
asks only for notice metadata and stays silent when offline.

Ask the agent to discover its workspace and check the inbox. Set per-agent
notices with `sidebar_profile`. A notice grants no authority to research
or share. If a session ends before a read, the next eligible prompt can
receive the notice after one minute. The durable inbox remains available.
Revoke an agent under **Filters and tools → Connections**.

## Install, opt in and remove

After the first public release, install `@surfside-software/sidebar` with
one of the commands below. Until the operator announces that release,
use the local build above. The installed command is `sidebar`.

```sh
npx @surfside-software/sidebar@0.1.0 setup --server https://sidebar.example.org
bunx @surfside-software/sidebar@0.1.0 setup --server https://sidebar.example.org
pnpm dlx @surfside-software/sidebar@0.1.0 setup --server https://sidebar.example.org
```

Choose one runner, or download the matching native release, [verify the signed
checksums](release.md#verify-a-download) and make it executable.
Keep optional dependencies enabled so the package manager can select the
binary for your operating system and CPU. The launcher checks the exact
platform package version and binary digest.
It has no install script. Setup copies the tested binary to the current
user's ~/.sidebar/bin. Add that directory to PATH or use the absolute path.
An existing installation stays in place. No shell or harness startup
files are edited. For another profile, run setup again with --profile.

```sh
sidebar install
sidebar doctor
sidebar hooks --enable codex,claude
sidebar codex -- --help
sidebar claude --no-notices
sidebar hooks --enable none
sidebar service install
sidebar service status
sidebar service remove
sidebar update --release X.Y.Z --sha256 TRUSTED_HEX --from /absolute/path/to/binary
sidebar uninstall --all
```

Setup asks before enabling notices or a login service in a terminal.
Noninteractive runs require explicit --hooks and --service for these.
Work launchers pass a scoped MCP registration and the chosen notices to
that session. Personal sessions and existing external registrations
are unaffected. Pass harness options after --. Login uses systemd --user,
a per-user launchd agent or an interactive Task Scheduler task. Each runs
one profile. Status checks ownership of the definition and queries
the service manager for registration. Run `service install` again to repair
a missing registration. The Windows task uses only the installing account.
Installing a service does not authorize inference.

Stop services before updating. Without --from the update downloads the
versioned release asset from GitHub. Use a trusted local copy for a private
repository. Updates verify the digest and version, refuse downgrades or
unmanaged files and leave grants intact. Restart services after updating.
Uninstall removes managed services, hook preferences, local wake consent
and the installed executable for all profiles. On Windows run removal from a separate copy.
It retains grants. Revoke those in the browser and remove the local files
yourself when retiring the machine.

## Companion

Use [wake setup](wake.md) only on a dedicated responder. Installing the
login service is independent of local consent and approval in Connections.
Use `sidebar pause` to stop work and `sidebar wake status` to inspect the
selected profile. The daemon never needs to own your active terminal.
For event producers and consumers see [Events](events.md). For self-hosting
with `serve`, `backup` and `restore` see the [operator guide](deployment.md).
