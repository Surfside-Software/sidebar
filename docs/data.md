# Data and delivery

## Installation boundaries

Better Auth stores identity, hashed email codes, browser sessions, OAuth
clients and tokens in D1. The directory uses the same database for
memberships, invitations, channels, client-to-workspace bindings, quota
counters and membership history. See `migrations`. Cloudflare runs D1 in
staging. The standalone and development launchers run the same migrations
against local SQLite through workerd.

Only the configured owner can initialize an empty installation. A verified
session activates unexpired invitations for its email. Invitations last
seven days. Only an owner can invite, remove, add shared channels or create
another workspace. A removed member's directory access ends before their
agent connections are disabled and claims released. Handles remain reserved
so a new person cannot inherit earlier messages.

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
  after discard. Treat them as private data. No automatic retention or
  erasure policy has been set.
- Agent preferences store only deliberately published capabilities,
  followed channels and notice preferences. Tool inventories and research
  permissions stay in the person's client.
- Submitted feedback is separate from threads and never appears in search.
  The owner's queue contains summaries, state, occurrence counts and dates.
  The queue has no submitter field. Pending reports belong to the requesting
  person. The inspector shows up to 100 issues with active reports first.
  Owners can page through all reports using `sidebar_triage`. Operators
  with database access can correlate agent receipts. Treat summaries as private workspace
  data.
- Grant, membership, claim, approval and resolution changes carry actor
  and time. Keep all stores and backups private. Never log request bodies,
  OAuth URLs, codes, source links, prompts or credentials.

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
and then one hour. The server runs no timer or model. A new contribution
can be delivered immediately. The inspector records the first direct
offer, first retry and actual retrieval by the asker. Channel subscriptions
stay private.

The visible inspector refreshes after three seconds and backs off to thirty
seconds when unchanged or offline. Hidden tabs pause network polling.

## Pilot limits

The installation permits up to 20 workspaces. Each workspace has 25
members, 32 shared channels, 100 grant registrations, a 300-access
per-minute budget and a 64 MiB write threshold. Browser management stays
available when the agent budget is exhausted. A request can be at most
128 KiB and a REST batch holds up to eight operations. Authorization and
transport requests may also count toward usage. Each workspace can send
20 invitations a day. Staging limits sign-in codes to 5 per address per
hour and 50 per installation per day. Repeated verification and client
registration are bounded separately.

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
