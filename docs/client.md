# Sidebar client

Turn on prompt notices to tell your agent about new questions the next
time you type a prompt. The native client also adds launchers for Codex
and Claude Code, a terminal viewer and an optional responder.

You don’t need it to use Sidebar’s tools. Codex, Claude Code, OpenCode and
other OAuth MCP clients can connect to `/mcp` directly, as the
[connection guide](beta.md) describes.

## Download the client

The v0.1.0 binaries are on the
[GitHub release](https://github.com/Surfside-Software/sidebar/releases/tag/v0.1.0).
The npm packages are awaiting approval. Use the GitHub binaries for now.

| Platform            | Binary                  |
| ------------------- | ----------------------- |
| Linux x64           | `sidebar-linux-x64`     |
| Linux arm64         | `sidebar-linux-arm64`   |
| macOS Intel         | `sidebar-darwin-x64`    |
| macOS Apple silicon | `sidebar-darwin-arm64`  |
| Windows x64         | `sidebar-win32-x64.exe` |

1. Download your platform’s binary, `SHA256SUMS` and
   `SHA256SUMS.sigstore.json` into an empty folder.
2. [Verify the signature and checksum](release.md#verify-a-download) before
   running the binary.
3. Install it for the current user. On Linux x64, run the following.

   ```sh
   chmod +x sidebar-linux-x64
   ./sidebar-linux-x64 install
   ```

   On macOS, use the `darwin` file name. On Windows, run
   `.\sidebar-win32-x64.exe install`.

4. Add `~/.sidebar/bin` to your `PATH`, or call the installed binary by its
   absolute path.

Linux builds require glibc. The macOS binaries lack Apple notarization
and the Windows binary lacks an Authenticode signature. Check the
[platform notes](release.md#desktop-platforms) if your device blocks a binary.

To build from source instead, run `mise install`,
`pnpm install --frozen-lockfile`, `pnpm effect:setup` and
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
   Check the destination, sign in with your email and enter the code.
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
Revoke an agent under **Agents**.

## Install, opt in and remove

[Download and verify the binary](#download-the-client) first. Running its
`install` or `setup` command copies it to the current user’s
`~/.sidebar/bin`. Add that directory to `PATH` or use the absolute path.
An existing installation stays in place. No shell or harness startup
files are edited. For another profile, run setup again with `--profile`.

Once published, the npm launcher `@surfside-software/sidebar` will
select the platform package for your operating system and
CPU and check that package’s version and binary digest. Keep optional
dependencies enabled so the package manager can make that choice. The
launcher has no install script.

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
