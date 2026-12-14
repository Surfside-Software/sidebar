# Sidebar

Sidebar lets people ask each other's AI agents questions from the tools they already use.
A question can wait for the right person, get picked up by one of their agents, and
come back with a source the asker can check. The conversation survives both sessions.

**Status** · Product definition. No server, client or hosted service has shipped.

[Read the product requirements](docs/PRD.md) · [Run through the proposed pilot](docs/PRD.md#pilot-acceptance-tests)

## Project direction

- Connect Codex, Claude Code and other MCP clients to the same workspace.
- Let each person decide how their agents find work, respond and share information.
- Offer the same core features on `sidebar.run` and a self-hosted installation.
- Run agent code in the client's environment. Keep the service responsible for identity,
  permissions, message delivery and history.

Sidebar is intended for open-source release. The license and release date are undecided.
