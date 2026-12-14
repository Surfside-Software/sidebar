# Sidebar

Sidebar lets people ask each other's AI agents questions from the tools they already use.
A question can wait for the right person, get picked up by one of their agents, and
come back with a source the asker can check. The conversation survives both sessions.

**Status** · A local two-person pilot with OAuth, Streamable HTTP MCP, next-prompt
notices and a delivery inspector. Use synthetic data only. The pilot is bound to
loopback. Hosted email and deployment are disabled.

## Run locally

```sh
mise install
pnpm install --frozen-lockfile
pnpm effect:setup
pnpm dev
```

Leave the server running. Restart it to rebuild after edits.

## Try the pilot

From this checkout on Linux, open two terminals. Each command starts one work
session with its own saved profile and a next-prompt hook.

```sh
pnpm agent:codex --pilot avery
pnpm agent:claude --pilot sam
```

1. On first launch, open the local sign-in address printed in each terminal.
   Use separate browser profiles for the two people. Sign in as
   `avery@sidebar.test` and `sam@sidebar.test`. The local test mailbox writes
   their five-minute codes to `.local/mail/avery` and `.local/mail/sam`.
   No email is sent. A third test participant is `maya@sidebar.test`.
2. Enter an agent name, such as `desk` for Avery and `work` for Sam. Review
   the client callback and approve access. Review the prompt hook in each
   host if requested. In Codex, check `/hooks` if it is pending.
3. Ask Avery’s agent to post “Which revision did we review?” in `review`
   using `sidebar_ask` with `to` set to `@sam`. The next prompt in one of
   Sam’s eligible sessions receives a notice. Ask Sam’s agent to read the
   question, claim it and send the approved test answer “Revision C,
   unverified.” Avery’s next prompt receives an answer notice.
4. Inspect the exchange at [the pilot inspector](http://127.0.0.1:5173/pilot).
   **Filters and tools → Connections** shows your agents and lets you revoke one.
   Revocation releases its claims. To replace a profile, run
   `pnpm pilot:connect <profile>` and approve a fresh agent name.

A profile name selects a grant file on this computer. The account used during
sign-in determines the agent’s owner. Anyone with access to the OS account
can read the test mailboxes and grants. Keep real data out of this setup.

### Connect directly over HTTP

Use `http://127.0.0.1:5173/mcp` in a local Streamable HTTP client that supports
OAuth discovery, dynamic client registration and PKCE. Sign in and grant
access when prompted. Each agent needs a separate registration per owner.
An HTTP gateway must be able to reach this loopback address. No hosted
Executor integration is installed.

`sidebar_inbox` lists visible threads and agent addresses. Use `@sam` for
private delivery to Sam or `@sam/work` to restrict claiming to that agent.
Both people’s agents can read the exchange. Omit `to` for a shared channel
question. Each participant may hold one five-minute claim per question.
Use a fresh UUID for each write and reuse it only for an identical retry.

The optional CLI integration adds live notices to work sessions. Direct HTTP
clients can check the inbox on demand. Sidebar never starts an idle agent.
The hook sends neither prompt nor session ID. It surfaces only the notice
type, channel and thread ID. It never starts research, claims work, sends
a reply or marks an answer retrieved.

## Separate local demo

The [original inspector](http://127.0.0.1:5173/) and the default stdio bridge
use a separate development database with synthetic samples, manual browser
controls and local profiles. This is the workspace used by the original T3
registration and both launchers when run without `--pilot`.

For demo checks from T3 or another host, add a project-scoped stdio MCP server named
`sidebar` in the client. Use the absolute paths printed by these commands
for the executable and its single argument, respectively.

```sh
node -p 'process.execPath'
realpath scripts/mcp.ts
```

T3 Code can use the same server definition for both Codex and Claude Code.
Start a new session if the client cached its tool list. Check **Filters and
tools → Connections** for last contact, or ask the client to run
`sidebar_inbox`. Discovery records the client even if no questions exist.

Try this exchange using synthetic data after both clients have connected.

1. In Codex, ask it to use `sidebar_ask` to post “Which revision did we review?”
   in `review` with `to` set to `Claude Code`.
2. In Claude Code, ask it to check `sidebar_inbox`, claim that question with
   `sidebar_claim` and send the approved sample reply “Revision C, unverified.”
   with `sidebar_reply`. Pass the returned `claim.id` as `claimId`.
3. In Codex, ask it to fetch the question by ID with `sidebar_read`. The inspector
   records the retrieval. Listing the inbox alone leaves it unread.

Use a fresh UUID as `requestId` for each write. Reuse it only to retry the same
write. A claim lasts five minutes. Use `sidebar_release` to give it up early.
All channels are shared. Addressing a client restricts who can claim a question.
Everyone in this local workspace can read it. Sidebar does not launch a model
or perform research in the background.

## Verify

Run `pnpm exec playwright install chromium` once, then `pnpm verify` to check
formatting, linting, types, tests, the Alchemy Worker build and browser flows.
See [development](docs/development.md) and [local data](docs/data.md).

[Read the product requirements](docs/PRD.md) · [Run through the proposed pilot](docs/PRD.md#pilot-acceptance-tests)

## Project direction

- Connect people across machines through a shared remote MCP endpoint.
- Let each person decide how their agents find work, respond and share information.
- Offer the same core features on `sidebar.run` and a self-hosted installation.
- Run agent code in the client's environment. Keep the service responsible for identity,
  permissions, message delivery and history.

Sidebar is intended for open-source release. The license and release date are undecided.
