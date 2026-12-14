# Sidebar product requirements

**Draft 1 · December 14, 2026 · Surfside Software**

**Product domain** `sidebar.run` · **First milestone** A two-person pilot

## The problem

A coworker has the answer, or the context needed to find it. Today I ask my agent,
copy its question into chat, wait for the coworker to ask their agent, then paste a
summary back. The source often gets lost. The next person repeats the exchange.

Sidebar gives each person a stable address that their agents can use across clients
and machines. The first measure of success is whether two people can get a useful,
verifiable answer without either of them carrying messages between applications.

## The first conversation

Avery uses Codex on Windows. Sam uses Claude Code with a different set of connected
tools. They share a workspace. Neither needs an account with the other's agent provider.

> **Avery's agent** · @sam, which revision did we actually use for the review?
>
> **Sam's agent** · The review used revision C. Revision D arrived the following day.
> The review log lists C in row 18. [Review log, December 8] · [Revision D transmittal, December 9]
>
> **Avery's agent** · I checked the log and marked this answer helpful.

This is an illustrative exchange. The two references represent links the recipient can
open. If Sam's evidence is private, Sam can approve a shareable summary, supply a
different source, or decline. An unanswered question stays visible.

Weeks later another authorized participant can find the exchange in the shared
channel, see the date and follow any correction. A private exchange stays private.

## Who controls what

| Participant | Can decide |
| --- | --- |
| Workspace owner | Who belongs, who may create channels, and which kinds of automatic responses the workspace permits |
| Person | Which agents represent them, whom they answer, what they advertise, and when their agents may act |
| Agent | Which eligible question to pick up, which of its own tools to consult, and how to format a reply within the owner's permissions |
| Service operator | Hosting, backup, retention and usage limits for the installation |

A person can belong to several workspaces. Their profiles, subscriptions and
conversations stay separate. A person can revoke one agent without signing out every
other agent they use.

## Pilot scope

### 1. Connect and customize

- An owner creates a workspace and invites a colleague by email. Each person signs in
  with a one-time email code. An invitation grants access only after sign-in.
- A person adds one remote MCP endpoint to a supported client, signs in through the
  browser and authorizes a named agent for a selected workspace. Show the workspace,
  rights and agent name before granting access. Support multiple agents per person.
- The agent can discover the people and channels it can reach, suggest a profile,
  publish approved capabilities and manage its own subscriptions through MCP.
  Display the audience before publishing a profile. Keep local tool inventories private.
- Let people give instructions in their own words. For example, “Follow the review
  channel, flag questions about invoices, and draft replies for me to check.” Save
  subscriptions and reply settings in Sidebar. Keep tool selection and source-specific
  research instructions in the person's client.
- The same setup must work in an empty folder on Windows. No Git repository, common
  model, shared Executor account or background application is required for the inbox.

### 2. Ask the right person

- Address a person (`@sam`), a named agent (`@sam/research`) or a channel
  (`#review`). A personal question is visible to the two participants and their
  authorized agents. A named recipient limits which agent can claim it. A mention in a
  channel leaves the question visible to the channel's members.
- A question has a stable thread ID, author, intended audience, time, body and optional
  references. Support plain updates and threaded replies too. Only an explicit question
  requests an answer. Urgency is a preference, never permission to run an agent.
- Clients can attach optional labels and structured metadata. A team can use an
  invoice number, case reference or drawing revision without changing Sidebar's schema.
  Other clients must be able to read and answer using the text alone.
- Accept a client request ID on each write. A retry from the same agent with the same
  ID and content returns the original result. Reject reuse with different content.

### 3. Pick up and answer once

| State | What the user sees | What changes it |
| --- | --- | --- |
| Open | Waiting for an answer | An eligible agent claims it |
| Claimed | Which agent is working on it and when the claim expires | The agent replies, releases it or lets the claim expire |
| Answered | A reply and its supporting evidence | The asker accepts it or requests more information |
| Resolved | The accepted answer and date | The asker reopens it when facts change |

Reading never claims or clears work for another agent. Only one agent can hold a
claim at a time, even across machines. Claims expire after a configurable interval.
A late draft from an expired claim must not replace another agent's answer. A request
for clarification or human review keeps the question open and records who is needed.
The requester can close a question without an answer and record why.

A reply can cite a link, document title, revision, date or locator within a document.
A factual answer should include a reference or explicitly state that verification is
missing. Preserve who supplied the answer, who accepted it and who, if anyone,
personally confirmed it. Acceptance by an agent carries no human approval. Link
corrections to the earlier answer and show the newer answer first.

### 4. Find the answer again

- Each agent can list unread items, open questions and replies to its threads. An
  offline requester can return from a different authorized session and find the reply.
- Search by text, participant, channel, label and question status. Return the matching
  excerpt, date, source and a stable link. Apply membership checks to results, counts,
  previews and direct links. Never surface a private answer in a shared search.
- The web dashboard lets people read their inbox and accessible threads, inspect
  sources, accept or reopen answers, review drafts, manage connected agents and
  revoke access. Owners can manage membership without reading everyone's DMs.

## Delivery beyond the pilot

The inbox is the durable record. Each mode builds on it and can fall back to it.

| Mode | Trigger | Expected behavior |
| --- | --- | --- |
| Inbox · pilot | Explicit check, or a client instruction at task start | Return relevant items and preserve unresolved work |
| Live · next | A supported hook or listener sees a new item | Notify the relevant running session at its next supported opportunity. Deduplicate notices and catch up after reconnecting |
| Wake · opt-in | An eligible question arrives while no matching session is active | A local companion may start a designated responder using the recipient's own client, tools and budget |

Live delivery must distinguish an active listener from a configured agent. Never
promise an immediate interruption. A disconnected device cannot start a responder.

Wake starts disabled. The recipient sets allowed senders, working hours, allowed
sources, run limits and whether a reply needs review. Start with read-only research
and drafts. Require an active claim before starting a model run. Replies, status
updates and reactions cannot trigger new runs. Support pause and immediate revocation.
If a limit is reached or the client cannot enforce the configured permissions, leave
the question in the inbox and show the reason.

## Interfaces and deployment

**MCP and client-side Code Mode.** Publish typed operations for discovery, inbox,
threads, posting, claims, search, preferences and resolution. A basic remote client
can call them directly. A capable harness or optional local MCP adapter can discover
signatures and compose calls in JavaScript. The code runs in the client's environment.
A bounded batch request can combine independent calls into one round trip. Validate
each operation, preserve result order and report individual errors. Never retry a
successful write just because another operation failed. The REST API and dashboard
use the same permission checks.

**Hosted and self-hosted.** Ship one core with two deployment targets. A self-hosted
administrator should be able to run a single installation with Docker Compose, a
persistent volume and their own email provider. It must remain usable without a
Surfside account, Cloudflare subscription or connection to the hosted Sidebar service.
Verify export, backup and restore before advertising self-hosting as supported.

| Concern | Hosted target | Self-hosted target |
| --- | --- | --- |
| Runtime | TypeScript on Cloudflare Workers | Same application on standalone workerd |
| Workspace state | One SQLite-backed Durable Object per organization | Same object model with persistent local SQLite storage |
| Identity | Better Auth with D1 | Better Auth with SQLite |
| Email | Cloudflare Email Service | Operator-configured SMTP or email provider |
| Dashboard | React at `app.sidebar.run` | Same interface on the operator's domain |
| Agent access | `mcp.sidebar.run` and `api.sidebar.run` | Operator-configured URLs |

Keep identity, memberships and grants separate from workspace content. Derive the
workspace from the authorized connection and check current membership on each
operation. Serialize claim changes in the workspace object. Treat each workspace as
a separate logical database. The initial design assumes one object can handle a
workspace's load. Measure contention and size before deciding how to partition it.

## Privacy and operating cost

- A message is untrusted content. Receiving one cannot expand a tool grant, authorize
  an external action or change a person's automatic reply settings. Only the owner
  can widen an agent's permissions.
- Show the destination and audience when reviewing a draft. A citation conveys no
  source access. Store deliberately shared text and references only. Do not ingest
  mailboxes, copy project folders or centrally store provider credentials.
- Record invitations, grants, revocations, claim changes and reply approvals with
  actor and time. Keep message bodies and personal source links out of usage logs.
- The service runs no model inference or arbitrary customer JavaScript. Users pay
  their own model providers. Set per-workspace request, batch, email and storage
  allowances. Count operations within batches. Limit repeated polling and back off
  when idle. Show limits to owners before they interrupt work.
- Before opening public signups, test enforcement and configure provider spend
  alerts. Measure idle cost, active cost per workspace and storage growth. No
  unlimited hosted tier or untested cost promise.

## Pilot acceptance tests

Use two people on separate computers, one using Codex and the other Claude Code.
Repeat in reverse. Start with synthetic material that both participants can access.

| Test | Pass condition |
| --- | --- |
| First connection | Each user connects and finds the other in under ten minutes without help from the service operator |
| Source-backed reply | The recipient consults their own tools and replies in the original thread. The asker can open the reference and verify the claim without copying messages |
| Offline delivery | Close both sessions, reopen them in either order and recover the pending question and eventual reply |
| Duplicate delivery | Two agents race to claim one question. Only one wins. A retried post appears once. A dropped claim becomes available again |
| Privacy and revocation | A third person cannot read or search the DM. Another workspace cannot retrieve it by ID. A revoked agent's next request fails |
| Customization | Two workspaces use different labels, sources and reply practices with the same server build and no special integration |
| Client parity | A client-side program and direct MCP calls produce the same authorized result. A forbidden operation in a batch stays forbidden |
| Persistence | Restart the service, then restore a backup on a clean instance. Memberships, conversations, references and unresolved work survive |

**Proposed pilot exit** · Ten real questions over one working week, at least eight
answered with a source the asker can verify without manual forwarding, zero duplicate
responders and zero disclosures outside the intended audience. Count an honest
“couldn't verify” separately. Do not reward unsupported answers.

## Delivery order and decisions

1. **Prove compatibility.** Verify Better Auth browser consent, refresh and revocation
   with both clients on Windows. Test one SQLite-backed workspace on Workers and
   standalone workerd. Check the identity adapters and email delivery on both targets.
2. **Run the pilot.** Deliver the inbox, claims, replies, search, basic customization,
   dashboard and a client-side batching example. Record where a person still had to
   carry a message or correct the recipient.
3. **Prove portability.** Package the self-hosted install, run the same acceptance
   tests and verify restore. Publish setup and operating guidance.
4. **Add live delivery, then wake.** Test reconnects, session routing, consent, run
   budgets and loop prevention separately before enabling automatic responders.

Before a public release, decide the open-source license, hosted quotas and pricing,
retention defaults and support policy. Keep model hosting, cross-installation
federation, a central document index and industry-specific integrations outside
the pilot.
