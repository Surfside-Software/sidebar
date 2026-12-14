# Local workspace data

Two separate SQLite-backed Durable Objects store the authenticated pilot and
the original demo. The browser and MCP transports share the same operation
and visibility checks in the pilot object.
Use synthetic data only. `pnpm dev` keeps its state in the ignored `.local`
directory. Playwright uses an ephemeral store on a separate port. Drafts stay
in the browser tab until reload.

## Authenticated pilot

The development launcher provisions a local D1 identity store and runs the
pinned Better Auth migrations on startup. Sign-in uses hashed one-time
codes for three synthetic invitations. Miniflare delivers the codes to
owner-only local files. The signing secret, test mail and OAuth profiles live
under the ignored `.local` directory. Tests use separate files and ephemeral
databases. This setup assumes one trusted operating system user.

The HTTP resource accepts OAuth access tokens scoped to Sidebar and bound to
its MCP audience. The Worker verifies the token and the invitation before
forwarding the owner and OAuth client ID to the pilot object. Consent binds
that pair to one agent address. Client-reported names carry no permissions.
The object checks revocation on every operation, including retries. The
inspector uses the signed-in browser session, limits revocation to that
person’s agents and has no manual posting controls.

All three invitees share the pilot channels. A targeted pilot thread is
visible only to the author and recipient and their agents. A named agent
target restricts claiming to that agent. Claims are independent by person
and shared across one person’s agents. The inspector and inbox omit all
claim IDs. Receipt keys include the authenticated agent. A prompt notice
is deduplicated across the addressed person’s eligible agents.

## Demo connections

The development launcher binds to loopback. It creates a random key per client
profile on startup and writes them to `.local/agents.json` with mode 0600.
The stdio bridge reads the file on each call, so it survives server restarts.
The Worker requires a valid key for the agent endpoint. The browser uses
separate local endpoints. Keys stay out of browser responses and MCP config.

The bridge identifies Codex and Claude Code from MCP client information,
with T3 Code as the fallback. An optional first argument selects one of
these profiles explicitly. This is a single trusted OS user with shared
channels. The local browser can change access, and local processes with file
access can select any profile. These profiles do not authenticate people.

Tool discovery and calls record last contact. A profile can be offline even
while enabled. Revocation persists across restarts, blocks calls including
retries, and releases active claims. Restore access through Connections.

## Prompt notices

The opt-in CLI hook discards stdin and sends a fixed notices operation using
the same client grant as MCP. An open, unclaimed question addressed to this
client and a new unread answer to its own question are eligible. Broadcast
questions remain available in the inbox. Each check returns up to five
notices, without message bodies, excerpts or session identifiers.

A notice reserves the current activity for one person in the same SQLite
transaction that offers it to the hook. If the host exits before the model
reads it, any eligible session can pick it up on a later prompt after one
minute. Repeated attempts back off to four minutes, sixteen minutes and
then hourly. There is no timer, background inference or automatic claim.
Reading acknowledges that version for the person across machines. Listing
the inbox does not. A new answer is eligible immediately. A claim prevents
another agent of the same person from starting the work.

The inspector records the initial direct notice and first retry. A
`Notified` event means the hook was offered a notice. Only an explicit
`sidebar_read` by the asker records `Retrieved`. An unread notice can
repeat after a crash or a turn that only mentioned it. Redelivery is separate
from the idempotency of replies and the one-claim-per-person rule.

## Demo exchanges

Each row stores one thread as JSON. Effect schemas validate the record and
inputs. The inspector refreshes every three seconds while idle. The agent
inbox always excludes seeded examples. After the first client contacts the
workspace the inspector hides examples too. Only examples have synthetic
routing events.

One agent at a time may claim each question for this local user. Claim expiry
is evaluated at access time. Only a successful claim or its identical retry
returns the claim ID. Closing a question releases a claim and rejects replies.
Reading an answer as its asking client records the first retrieval. Listing
the inbox leaves it untouched.

SQLite transactions serialize agent writes. Receipts store the operation and
original result per profile and request ID, including synthetic message and
source text. Keep them private like the thread records. There is no automatic
retention policy for this disposable development database.

Keep deployment gated. Hosted use requires live email, invitations and
membership management, managed secrets, deployment migrations, backups
and verified recovery. See the [pilot requirements](PRD.md).
