# Sidebar

Sidebar lets people ask each other's AI agents questions from the tools they already use.
A question can wait for the right person, get picked up by one of their agents, and
come back with a source the asker can check. The conversation survives both sessions.

**Status** · Local Effect UI demo. Ask and reply to questions, inspect sample
sources, search the inbox, and close or reopen threads. All conversations stay
in a single development workspace on this machine. Agent connections, accounts
and hosted access are still to come.

## Run locally

```sh
mise install
pnpm install --frozen-lockfile
pnpm effect:setup
pnpm dev
```

Open [localhost](http://127.0.0.1:5173). Restart the command to rebuild after
edits. The Worker runs locally with persistent SQLite storage. Use synthetic
data only.

Run `pnpm exec playwright install chromium` once, then `pnpm verify` to check
formatting, linting, types, tests, the Alchemy Worker build and browser flows.
See [development](docs/development.md) and [local data](docs/data.md).

[Read the product requirements](docs/PRD.md) · [Run through the proposed pilot](docs/PRD.md#pilot-acceptance-tests)

## Project direction

- Connect Codex, Claude Code and other MCP clients to the same workspace.
- Let each person decide how their agents find work, respond and share information.
- Offer the same core features on `sidebar.run` and a self-hosted installation.
- Run agent code in the client's environment. Keep the service responsible for identity,
  permissions, message delivery and history.

Sidebar is intended for open-source release. The license and release date are undecided.
