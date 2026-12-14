# Pilot evidence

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
