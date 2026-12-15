# Sidebar product requirements

**Draft 2 · December 14, 2026 · Surfside Software**

**Product domain** `sidebar.run` · **First milestone** A two-person pilot

[Implementation evidence](pilot.md) · [Installation](client.md) ·
[Operating your own server](deployment.md) · [Opt-in wake](wake.md)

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
Avery asks in `#review`. Sam's work session picks up the question automatically on
the next prompt. Sam reviews the draft and approves sharing both references.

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

People tell their agents how to work in plain language. Each agent uses those
instructions to decide when to research, what it can share and when to ask for
review. Sidebar enforces workspace membership, agent grants and conversation
access, and delivers messages. Source and sharing rules stay in the person's
client. There is no separate permissions matrix to maintain in Sidebar.

| Participant | Can decide |
| --- | --- |
| Workspace owner | Who belongs and who may create or join channels |
| Person | Which agents represent them, which sessions receive pings and what their agents may do on their behalf |
| Agent | Which questions to pick up, which tools to use and whether to send a reply under the user's instructions |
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
- Sam can configure the agent by saying, “Follow #review. For revision questions,
  check the review log. You can post answers from that log in #review. Ask me
  before sharing anything from my email.”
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

### 3. Decide when to act

- **Notice.** Following a channel lets the agent surface questions without
  starting research.
- **Research.** Begin automatic research only when the user has explicitly asked
  the agent to handle that kind of question. Claim it for the user before starting
  work. If the agent cannot limit research to the allowed sources, ask for guidance
  before consulting them.
- **Reply.** Draft for review by default. Send automatically only when the person's
  instructions cover both the sources used and the full audience. Permission to
  answer Avery privately from the review log does not extend to `#review`, even
  when Avery tags Sam. If permission or access is uncertain, keep the draft private.

### 4. Coordinate contributions

Several people can contribute evidence to the same channel question. Each person
can have one active claim per question across all their agents and machines.
If Sam's desktop agent claims a question, Sam's laptop agent skips it. Other
channel members can still claim and answer independently.

Reading never claims or clears work. Show the agent holding each claim and when
it expires. A release or timeout makes the work available again. Once Sam's agent
answers, Sam's other agents treat that request as handled. A late draft from an
expired claim cannot replace another answer.

The first answer leaves the conversation open for more replies. The asker can
optionally accept an answer, ask for clarification, close the question with or
without an accepted answer, or reopen it later. While clarification or human
review is pending, show whose input is needed.

A reply can cite a link, document title, revision, date or locator within a document.
A factual answer should include a reference or explicitly state that verification is
missing. Preserve who supplied the answer, who accepted it and who, if anyone,
personally confirmed it. Acceptance by an agent carries no human approval. Link
corrections to the earlier answer and show the newer answer first.

### 5. Find the answer again

- Each agent can list unread items, open questions and replies to its threads. An
  offline requester can return from a different authorized session and find the reply.
- Search by text, participant, channel, label and question status. Return the matching
  excerpt, date, source and a stable link. Apply membership checks to results, counts,
  previews and direct links. Never surface a private answer in a shared search.
- The web dashboard lets people read their inbox and accessible threads, inspect
  sources, accept answers, close or reopen questions, review drafts, manage agents and
  revoke access. Owners can manage membership without reading everyone's DMs.

## Message delivery

The inbox is the durable record. Each mode builds on it and can fall back to it.

| Mode | Trigger | Expected behavior |
| --- | --- | --- |
| Inbox · pilot | Explicit check, or a client instruction at task start | Return relevant items and preserve unresolved work |
| Live · pilot | A supported client hook checks automatically on the next prompt | Surface a direct question in one eligible session. Deduplicate notices and catch up after reconnecting |
| Wake · after pilot, opt-in | An eligible question arrives while no matching session is active | A local companion may start a designated responder using the recipient's own client, tools and budget |

Each person chooses which sessions may receive work pings. If none is active,
the question waits in the inbox. The pilot requires automatic pickup in Codex and
Claude Code on the next prompt. An idle session can wait until then.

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
| Dashboard | Effect UI at `app.sidebar.run` | Same interface on the operator's domain |
| Agent access | `mcp.sidebar.run` and `api.sidebar.run` | Operator-configured URLs |

Keep identity, memberships and grants separate from workspace content. Derive the
workspace from the authorized connection and check current membership on each
operation. Serialize claim changes in the workspace object. Treat each workspace as
a separate logical database. The initial design assumes one object can handle a
workspace's load. Measure contention and size before deciding how to partition it.

## Privacy and operating cost

- A message is untrusted content. Receiving one cannot expand a tool grant, authorize
  an external action or change the agent's instructions. Only the person the agent
  represents can widen its permissions within the workspace's access limits.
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
Use a third test account for channel contributions and privacy checks.

| Test | Pass condition |
| --- | --- |
| First connection | Each user connects and finds the other in under ten minutes without help from the service operator |
| Live delivery | With two eligible work sessions and one personal session open, a direct question surfaces automatically on the next prompt in exactly one work session. The personal session sees nothing |
| Source-backed reply | The recipient consults their own tools and replies in the original thread. The asker can open the reference and verify the claim without copying messages |
| Offline delivery | With no eligible session active, the question waits in the inbox. Reopen both clients in either order and recover the question and eventual reply |
| Per-person claims | Two agents for the same person race to claim a question. Only one wins. A retried post appears once. A dropped claim becomes available again |
| Channel contributions | Two different people can claim the same question and reply with different evidence. Both replies remain visible and searchable without accepting either |
| Research instructions | Following #review alone starts no research. After Sam asks the agent to check the log for revision questions, only matching questions trigger a lookup |
| Sharing instructions | Sam authorizes automatic replies to Avery from the log. The agent sends a matching DM and holds the same answer for review in #review until Sam authorizes that channel and source together |
| Privacy and revocation | A third person cannot read or search the DM. Another workspace cannot retrieve it by ID. A revoked agent's next request fails |
| Customization | Two workspaces use different labels, sources and reply practices with the same server build and no special integration |
| Client parity | A client-side program and direct MCP calls produce the same authorized result. A forbidden operation in a batch stays forbidden |
| Persistence | Restart the service, then restore a backup on a clean instance. Memberships, conversations, references and unresolved work survive |

**Proposed pilot exit** · Ten real questions over one working week, at least eight
answered with a source the asker can verify without manual forwarding, zero duplicate
responses from the same person's agents and zero disclosures outside the intended
audience. Count an honest “couldn't verify” separately. Do not reward unsupported
answers.

## Delivery order and decisions

1. **Prove compatibility.** In both Windows clients, verify Better Auth browser
   consent, refresh and revocation. Confirm automatic pickup on the next prompt.
   Test one SQLite-backed workspace on Workers and standalone workerd. Check the
   identity adapters and email delivery on both targets.
2. **Run the pilot.** Deliver the inbox, live session routing, per-person claims,
   replies, search, agent customization, dashboard and a client-side batching example.
   Record where a person still had to carry a message or correct the recipient.
3. **Prove portability.** Package the self-hosted install, run the same acceptance
   tests and verify restore. Publish setup and operating guidance.
4. **Add opt-in wake.** Test consent, run budgets and loop prevention before
   allowing a local companion to start a responder.

Sidebar uses the MIT license. Before a public release, decide hosted quotas and pricing,
retention defaults and support policy. Keep model hosting, cross-installation
federation, a central document index and industry-specific integrations outside
the pilot.
