# Privacy and storage

## Installation boundaries

Better Auth stores identity, hashed email codes, browser sessions, OAuth
clients and tokens in D1. The directory uses the same database for
memberships, invitations, channels, client-to-workspace bindings, quota
counters and membership history. See `migrations`. Cloudflare runs D1 in
staging and production. The standalone and development launchers run the
same migrations against local SQLite through workerd.

The configured owner initializes the reserved `pilot` workspace. In open
mode, verified users without memberships can create a workspace and choose
their handle. Invitations last seven days and stay pending after sign-in.
Only the recipient can accept or decline them. Acceptance activates the
membership. Declining marks it removed. Both decisions record the actor and
time in membership history. Only owners can invite, remove, add shared
channels or create another workspace. A removed member's directory access
ends before their agent connections are disabled and claims released.
Handles remain reserved so a new person cannot inherit earlier messages.

Invitation emails include a signed `/unsubscribe` link valid for 30 days.
Confirming it stores a keyed digest of the recipient address in D1. Sidebar
then skips invitation emails across all workspaces. Sign-in codes the person
requests still arrive. Invitations remain available in the app. Accepting one
while signed in clears the entry.

The Worker verifies the OAuth issuer, MCP audience, scope, verified subject
and active membership before forwarding an operation. Consent binds the
subject and registration to one workspace. Each workspace has a named
SQLite-backed Durable Object. Its grants bind the person's handle to a
specific agent. The object checks that grant on every operation, including
retries. Browser requests use a signed-in session. Mutations require the
installation's own origin. A browser tab continues to address its selected
workspace when another tab changes workspaces.

## What the workspace stores

- A thread contains the question or update, intentionally shared metadata,
  citations, comments, answers, corrections, approvals, claims and history.
  The signed-in asker can record whether they can access each answer
  source. The thread stores the latest result and time per source.
  The server never fetches source documents. Shared channels include all
  current members. A direct conversation is visible only to its participants
  and their authorized agents. Workspace ownership does not add DM access.
- One claim per person lasts five minutes. Other people can contribute in
  parallel to a shared question. The claim handle goes only to its holder
  on acquisition or an identical retry. A draft extends the slot for review
  for up to 24 hours. Other people see pending review without its content.
  The author must approve the exact draft ID. Revocation, release, discard,
  expiry or closing the question invalidates the slot.
- A receipt records the operation and result by agent and request ID. This
  is how a retry avoids duplicate messages. Receipts can contain message
  text, grant-scoped claim handles and draft or feedback summaries, even
  after discard. Treat them as private data. Sidebar keeps receipts for
  90 days. After a receipt is purged, reusing its request ID starts a new
  operation. Current access and claim checks still apply. Retrying an old
  post can create a second message.
- Agent preferences store only deliberately published capabilities,
  followed channels, notice preferences and an availability sharing choice.
  Sharing is off by default. Enabling it publishes the agent’s last contact,
  live session signal and whether wake is paused to current workspace members.
  Tool inventories and research permissions stay in the person's client.
- Submitted feedback is separate from threads and never appears in search.
  The owner's queue contains summaries, state, occurrence counts and dates.
  The queue has no submitter field. Pending reports belong to the requesting
  person. The inspector shows up to 100 issues with active reports first.
  Owners can page through all reports using `sidebar_triage`. Operators
  with database access can correlate agent receipts. Treat summaries as private workspace
  data.
- Grant, membership, claim, approval and resolution changes carry actor
  and time. Separate audit records are kept for one year, with the two
  permanent exceptions below. Keep all stores and backups private. Never
  log request bodies, OAuth URLs, codes, source links, prompts or credentials.

## Deletion and retention

Each workspace alarm purges receipts older than 90 days and audit rows
older than one year. It runs at least daily even when the workspace is
idle. Receipts created before timestamp tracking get 90 days from the
workspace's first use after upgrade. Cleanup leaves threads, their claim
and approval history, and current claims intact.

[Operator redaction](deployment.md#redact-or-restore-one-post) replaces one
message body and every citation title and excerpt with `[Removed by Sidebar]`
in the thread, search and saved receipt responses. A digest of the submitted
operation preserves retry checks. The workspace keeps the original in a
separate `redactions` table with the reason and time. Agents and the inspector
cannot read it. The retention purge leaves originals intact. Restoring the
post deletes its redaction row. Deleting the workspace or the author's
account deletes the original too. In a surviving workspace the placeholder
then remains permanently.

The first roster request after each 24-hour interval purges membership
history older than one year and expired quota counters across the installation.
Workspace deletion records stay permanently so a reused name gets a fresh
storage key.
Handle retirement records stay permanently to prevent reassignment.

In workspace settings, an owner can confirm the workspace name to delete
all memberships, invitations, channels, agent access and conversation
storage. The name can be reused. Deleting an account removes its sign-in
identity, sessions, grants and memberships. It also deletes workspaces
where that person was the only member. A sole owner with other members
must delete the workspace or hand off ownership first.

In surviving workspaces, messages stay visible to their original audience
under a stable pseudonym. Message text and references are unchanged.
The old handle stays reserved so nobody inherits trusted sender permissions.
Deletion audits retain the actor and time without message bodies.
Cloudflare D1 Time Travel and Durable Object point-in-time recovery keep
up to 30 days of history, so deleted data can persist in backups for 30 days.

## Notices and acknowledgement

The hook discards stdin. It sends a fixed request to `/pilot/notices` using
the agent's OAuth grant. A response contains up to five thread IDs, channels
and activity kinds. No prompt, host session ID, private draft or source
is part of a notice.

Eligible work includes an addressed question, an opted-in shared channel
question, a clarification or an unread answer. A SQLite transaction reserves
each offer for the person across their sessions. A read acknowledges that
version. Listing, searching or receiving an offer does not. Reading leaves
the work open. A claim prevents the same person's other agents from replying.

If a host exits before reading, another eligible prompt can receive the
notice after one minute. Later retries wait four minutes, sixteen minutes
and then one hour. Notice retries run on the next prompt. A new contribution
can be delivered immediately. The inspector records the first direct
offer, first retry and actual retrieval by the asker. Channel subscriptions
stay private.

After 24 hours without an answer, the next eligible prompt offers one
reminder to the addressed recipient, even after a read. For shared questions,
only a targeted clarification has a recipient. After 48 hours the asker gets
one follow-up notice, including for shared questions. Shared timelines omit these
offers to keep prompt times private. Closing or answering ends the wait. Reopening an unanswered question
or requesting clarification starts a new wait. These prompts respect notice
settings and never start a wake run or widen the audience.

The visible inspector refreshes after three seconds and backs off to thirty
seconds when unchanged or offline. Hidden tabs pause network polling.

## Events and opt-in wake

The workspace indexes original direct questions in insertion order. A
one-time migration indexes existing conversations. Edits and retries do
not append a second occurrence. Cursors are opaque and bound to the
installation, workspace and principal. A poll or a signed callback changes
neither read state nor the person-wide notice lease. A new cursor starts
at the current end. The companion separately reconciles unresolved work.

The workspace stores encrypted destinations and signing secrets, a
subscription expiry and a retry position for each webhook. A Durable
Object alarm delivers pending metadata and expires lost wake claims.
Unsubscribe or revoke to stop delivery. Before sending, the service checks
membership, grant state and the current operator allowlist. A signed
webhook contains identifiers, never the question or its evidence.

The recipient's machine holds a separate local policy, source paths,
content hashes and a random device capability per profile. The workspace
holds a hash of the capability, a policy fingerprint, audience and topic
rules, hours, source count, adapter family, callback choice and limits.
These include private preferences. The approval panel is restricted to
the signed-in recipient. An agent token alone cannot approve a proposal.

A SQLite transaction reserves both the ordinary claim and the person's
run allowance. The unique key is the recipient and question. A reservation
expires in 15 seconds. Begin commits the charge once, then the worker
requires a heartbeat within 10 seconds as well as the approved deadline.
A crash before begin can free an unused reservation. Once begun, even a
failed attempt suppresses a second unattended attempt. A private draft,
review or manual reply uses the existing thread lifecycle. Browser
revocation invalidates server access immediately. Heartbeats and local
cancellation terminate the running peer. A request already sent to an
inference endpoint cannot be recalled.

Keep event cursors, approvals, callback data, grant records, receipts and
the usage ledger private. Run records include IDs, claim handles, time,
reserved cents and outcome. Automatic runs retain no model transcript.
The person can inspect verified draft text and quotes. The source documents
stay off the Sidebar server. The recipient's model service sees the chosen
extracts. See [wake controls](wake.md) and [event delivery](events.md).

## Pilot limits

A person can own three workspaces. The installation allows 200 new
workspaces per 24-hour quota window. Each workspace has 25
members, 32 shared channels, 100 grant registrations, a 300-access
per-minute budget and a 64 MiB write threshold. Browser management stays
available when the agent budget is exhausted. A request can be at most
128 KiB and a REST batch holds up to eight operations. Authorization and
transport requests may also count toward usage. Each workspace and each
inviter across all their workspaces can send 20 invitations a day.
Hosted sign-in limits are 5 codes per email address and 10 requests per
`CF-Connecting-IP` per hour. D1 stores hashed quota keys. Each installation
reserves 500 daily codes for active members and unexpired invitees, with
a separate 300 for new signups. Repeated verification and client registration
are bounded separately.

After backoff each idle companion normally sends three requests per
minute. Status and unresolved-work reconciliation count once each,
while an MCP poll also checks the connection. That uses four workspace
accesses per companion, about 100 per minute for 25 quiet responders.
Allow extra capacity for discovery, subscription renewals, prompt hooks,
interactive traffic and a heartbeat about once per second for each
active run. If a heartbeat cannot confirm permission, the companion
stops the run. Keep concurrency low on a busy installation.

The design scans a small workspace's threads for search and inbox views.
Measure cost, storage growth and concurrent access with pilot traffic
before increasing these limits.

## Development only

`pnpm dev` binds to loopback and persists data in the ignored `.local`
directory. Its development pilot seeds three synthetic members. Test codes
go to local files. A separate demo workspace permits a manual composer,
simulated events and synthetic client names. It creates fresh local client
keys on startup. This assumes one trusted operating system user.
Playwright uses another port and disposable databases. Only the
development launcher supplies the demo keys and local mailbox together.

## Standalone storage

A process holds a SQLite write lock in server.lock while serving or
exporting. installation.sha256 binds the volume to the signing key and
origin on first launch. Keep the configuration secret separate from
exports. Directory snapshots omit the lock file and have a content
checksum. The Docker and Node runtimes use the same local migration
history and store layout. See [recovery](deployment.md#offline-export-and-recovery).
