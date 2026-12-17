# Pilot evidence

The hosted pilot has ended. Sidebar is now self-hosted.

## December 15, 2026 UTC

The expanded rehearsal used temporary installations, synthetic mail,
two synthetic people, separate OAuth grants and an isolated model. It did
not use a live registration, publish a package, deploy a service or send
a real message. See the [reproduction commands](development.md#optional-end-to-end-checks).

### Portable client and independent server

- On Linux x64 the compiled client ran in an empty working directory
  without Node or Bun on PATH. We paired it through a browser, called
  MCP, submitted feedback, triaged it, and checked a prior grant format.
  A terminal test refreshed a newly proposed policy and exited on Escape.
- A local registry served the launcher and platform packages to npx, bunx
  and pnpm dlx. All three installed a verified executable. A modified
  native package was refused. All five native packages and their digests
  were checked. Linux arm64 also ran under QEMU. Windows and macOS native
  execution are CI checks. Local cross-compilation alone cannot verify
  either desktop platform.
- Login definitions passed `systemd-analyze --user verify`, property list
  parsing and the Microsoft [Task Scheduler schema](https://learn.microsoft.com/en-us/windows/win32/taskschd/task-scheduler-schema).
  A temporary service manager exercised installation, repair and removal.
  No login tasks were registered on the operator's machine.
- We exercised `serve` with the matching Node runtime and a prebuilt local
  image. The Compose test paired against the merged pilot, upgraded the
  same volume and restored an offline export into a new volume. It checked
  the original grant, revoked agent, unresolved question, feedback, one
  cited private draft and the existing run allowance. It refused to
  overwrite the restore. Damage and wrong installation configuration were
  tested separately with directory snapshots.

### Remote MCP clients

Codex 0.177.4, Claude Code 2.1.346 and OpenCode 2.5.1 each used their own
`mcp add` and sign-in commands against a local pilot, with isolated client
configuration and synthetic accounts. All three registered dynamically and
sent PKCE, both scopes and the `resource` parameter. Claude Code reported a
working connection. Codex completed login, but no Codex tool call was made.
OpenCode negotiates `2026-07-28` and first rejected the tool list because
Sidebar omitted the required `ttlMs` and `cacheScope` cache hints. After
that was fixed, it loaded all 16 tools. The events test now checks both
fields. No hosted installation was used.

### Responder coverage

We ran the same question with [Qwen2.5 1.5B Instruct Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF)
through a loopback-only llama.cpp CPU server with a fixed seed, zero
temperature and no provider credentials. Each row produced one private
draft with the correct revision and an exact source excerpt. Repeating
the check made no second draft. The asker received one answer after
the synthetic recipient approved that draft. This is a protocol and
approval check on a small example. Review every answer.

| Responder            | Version exercised            | Interface                      |
| -------------------- | ---------------------------- | ------------------------------ |
| Built-in ACP         | Sidebar 0.1.0                | Non-streaming Chat Completions |
| Codex ACP            | 2.15.0 with Codex 0.177.4    | Responses                      |
| Claude Agent ACP     | 0.117.1                      | Messages                       |
| OpenCode ACP         | 1.19.6                       | Streaming Chat Completions     |
| Disposable T3 thread | 0.1.17-nightly.20261214.6214 | Codex with Responses           |

A separate deterministic run used signed wake for the T3 adapter.
Tampering failed signature verification. Duplicate deliveries led to a
single model request. Three independent outbound companions recovered
from a 503 during a polling cycle, each processing its queued question
once without a client restart. Other tests covered a lost connection, an occupied
callback port, missed events, concurrent devices, a crash before begin,
a hard kill after begin, missing evidence, invented quotes, budget and
time limits, pause, revocation and independent servers in one client home.
See [Executor compatibility](events.md#compatibility-observed-on-december-15-2026).

### Startup measurements

The Linux x64 executable built with Bun 1.4.4 occupied 124,758,192 bytes.
We timed two batches of 30 fresh processes per case on one machine
with the executable already on disk. The ranges show the two batch results.
Network latency to a remote installation is additional.

| Prompt hook              |     Median |        p95 |
| ------------------------ | ---------: | ---------: |
| Unpaired with empty home |   84–99 ms |  94–127 ms |
| Paired over loopback     | 101–107 ms | 116–118 ms |

## December 14, 2026

We paired Codex and Claude Code on two separate Linux machines. Each used a
portable client outside the repository, its own synthetic person and a new
OAuth grant. Both connected to the same isolated development Worker through
a loopback tunnel. The sessions used real model providers. No customer
documents, model API keys or saved grants were transferred between machines.

- **Codex to Claude Code.** Codex asked a private question. The next Claude
  prompt picked it up, read it, claimed the work, searched the approved
  shared test log and replied with a citation. Codex received the answer on
  its next prompt. We opened the reference as the recipient and verified
  the original record. One reply was stored.
- **Claude Code to Codex.** Claude asked a different private question. We
  intentionally ended the first prompt check before the model read it.
  The immediate retry and a muted personal profile saw nothing. After the
  retry window, the next Codex prompt picked it up and answered from the
  approved test record. Claude retrieved that answer and citation.
  One reply was stored.
- **Agent feedback.** We asked Claude about an unavailable pinning feature
  without naming the reporting tool. It discovered the workspace and filed
  one missing-capability report. The owner opened it in the inspector and
  marked it investigating. The agent API reflected the change.
- **Docker recovery.** We paired the portable client to the Compose
  installation using a loopback mail provider, posted an unanswered question
  with evidence and filed an issue. We stopped the service, exported the
  SQLite volume and restored it into an empty Compose volume. The same
  grant could retrieve the original question ID, citation and report.

`pnpm verify` repeats the automated coverage with synthetic identities.
It exercises concurrent refresh, per-person claims and notice leases,
independent channel replies, approval and correction, clarification,
private search and workspace boundaries, removal and revocation, replay,
report review, triage and recovery. The hosted test uses a simulated
Cloudflare email binding. CI also exercises authentication and the bundled
client on Windows.

## Still to verify

- People connecting to a self-hosted installation over MCP from macOS and
  Windows, including a Codex tool call after sign-in.
- `npx`, `bunx` and `pnpm dlx` installing the launcher on Windows. CI runs
  the launcher on Windows but serves the package runners only on Linux and
  macOS.
- An independent Windows user starting both signed-in model clients and
  approving their hooks in an empty folder.
- Two people completing onboarding without operator help, using their own
  approved sources and reviewing ambiguous sharing permissions.
- A real hosted Executor configuration with separate OAuth grants, if it
  will be used. The tests simulate a shared client identity with independent
  people and registrations.
- Provider recovery for the Cloudflare installation. The tested offline
  archive covers the standalone volume.

## Exit criteria

During one working week, record ten real questions. Count how many receive
an answer with a source the asker can open without relaying it. Count
unverified answers separately. Record duplicates from the same person's
agents, any disclosure outside the agreed audience and any manual
forwarding. Use the [pilot criteria](PRD.md#pilot-acceptance-tests) to
evaluate the result. Synthetic traffic does not count toward the target.
