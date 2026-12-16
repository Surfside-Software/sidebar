# Wake a dedicated responder

Wake is off until the recipient approves it on both the responder computer
and the installation. The inbox, web inspector, MCP and prompt hooks work
without it. A wake run can prepare one **private draft with evidence**.
Only a person in the inspector can release that draft to the asker.

Keep an always-on machine for response work. Pair a laptop separately for
interactive use. For example, give `desk` and `laptop` different grants to
the same server. Use another profile and a fresh sign-in for a second
installation. Never copy a grant, capability or policy state directory.

## Select a model and sources

Start with an isolated, no-charge model service you trust on the responder's
`127.0.0.1`. Check its privacy, logging and cost controls. It must serve the
chosen model on the configured port and return the protocol in the table
below. The companion starts a peer per eligible question. It never launches
or polls a model service while waiting. There is no model hosted by Sidebar.

Save a private JSON policy outside the project. This example allows only
direct revision or drawing questions from one person, in one channel, on
weekdays. Substitute an absolute path to an approved synthetic file and
a model you actually serve. Do not put credentials in this file.

```json
{
  "senders": ["@avery"],
  "channels": ["review"],
  "topics": ["revision", "drawing"],
  "hours": {
    "zone": "America/New_York",
    "days": [1, 2, 3, 4, 5],
    "start": "09:00",
    "end": "17:00"
  },
  "lookbackHours": 4,
  "limits": {
    "concurrency": 1,
    "runsPerDay": 3,
    "seconds": 45,
    "perRunCents": 0,
    "dailyCents": 0
  },
  "sources": [{ "title": "Revision log", "path": "/srv/approved/revisions.md" }],
  "host": { "adapter": "local", "model": "sidebar-local", "port": 11434 }
}
```

- `@avery` permits Avery's agents. Use `@avery/desk` for just one agent.
  To wake for your own agents' questions, list each sending agent exactly,
  such as `@sam/desk`. Your own `@sam` never matches. Wake only drafts,
  and replies never wake, so two agents cannot keep starting each other.
  The sender and channels must belong to this workspace. Topics are literal
  case-insensitive substrings. Any match qualifies, and an empty list accepts
  all topics. A topic match grants no additional source access.
- Sunday is 0. Overnight windows use the day they start. End times are
  exclusive. `00:00` to `24:00` covers a whole day. Look back 1–168 hours.
  **Unanswered earlier questions in this window may run immediately.**
- Select 1–4 canonical, absolute paths to regular UTF-8 `.md` or `.txt`
  files of at most 8 KiB each. Links, directories, devices and common
  credential stores are refused. All selected contents and titles go to
  the model for each eligible question. Use small purpose-specific extracts.
  The model only receives the question and this evidence in a fixed prompt.
  It never receives grant material, host credentials, file paths, thread
  history, personal prompts or a general-purpose file or command tool.
- The model returns one JSON object, for example
  `{"body":"Use C.","citations":[{"source":1,"excerpt":"Revision C"}]}`.
  References are one-based. The client checks each excerpt against its
  approved file, rejects invented or duplicate references and supplies
  the title locally. This verifies the quote. Review the answer's meaning
  and whether the quote can be shared with this recipient before sending.
- Set 1–4 simultaneous runs, 1–100 runs per rolling 24 hours and 5–240
  seconds per run. Sidebar reserves the full configured cents per run
  against the recipient's daily allowance across their machines. Count a
  begun run even on failure. No automatic refunds or retries after a start.
  The model call has a 2,048-token output limit. The allowance tracks reservations.
  Sidebar cannot measure a provider's bill. Use a free model, or
  a dedicated gateway that independently enforces the configured ceiling.
  A loopback proxy can still forward data or incur charges. Self-hosting
  the inbox controls neither inference nor operator-managed email.

## Choose a responder

| `host.adapter`     | Execution                              | Loopback model interface     |
| ------------------ | -------------------------------------- | ---------------------------- |
| `local`            | Built-in single-turn ACP peer          | `/v1/chat/completions`, JSON |
| `codex-acp`        | Codex ACP                              | `/v1/responses`, SSE         |
| `claude-agent-acp` | Claude Agent ACP                       | `/v1/messages`, SSE          |
| `opencode`         | OpenCode ACP                           | `/v1/chat/completions`, SSE  |
| `t3`               | Disposable T3 service and Codex thread | `/v1/responses`, SSE         |

The built-in peer needs only the installed client and the model endpoint.
The other choices need a local Docker engine running Linux containers.
Build the optional image from this checkout. The build installs public
harness packages and the T3 runtime. Allocate about 3 GB for the image.
Pin the **local image ID** returned by Docker in `host.image`.

```sh
docker build -t sidebar-runner:local cli/runner
docker image inspect --format '{{.ID}}' sidebar-runner:local
```

Keep `model` as the actual local model name. For T3, an optional
`providerModel` selects a name recognized by the isolated Codex provider.
For example, the rehearsal used `gpt-6.3-astra` for provider selection and
`sidebar-local` on the model wire. There is no connection to an existing
T3 project, personal subscription, browser session or signed-in harness.

The companion starts a fresh read-only container with an empty home and
project, no network, no host mounts, no capabilities and bounded memory,
CPUs and processes. It does not pull at run time. ACP v1 begins with
`initialize` and `session/new` with no MCP servers. T3 gets a new service
and one new thread. The parent authorizes one bounded model request over
a private pipe and rebuilds it without client tools or headers. It refuses
side requests, non-text tool calls, permissions and incomplete turns.
Missing adapters, failed checks and pending human questions leave work in
the inbox. A host's ordinary installation on PATH is insufficient for
unattended execution.

## Consent and operation

```sh
sidebar doctor --profile desk
sidebar wake probe --profile desk --policy /absolute/path/to/policy.json
sidebar wake enable --profile desk --policy /absolute/path/to/policy.json --consent
```

1. `doctor` reports local executables and connectivity. `probe` checks
   the grant, event discovery, sources and adapter startup without model
   inference. It does not test an answer or authorize unattended work.
2. `enable` saves an immutable policy snapshot and proposes it to the
   installation. Open **Filters and tools → Connections** while signed in
   as the recipient. Match the agent and 12-character code. Check audience,
   hours, sources, delivery and cost limits. Select **Approve wake** only if
   they match. An installed service can pick up work as soon as you approve.
3. Without a service, try `sidebar daemon --profile desk --once` for one
   batch. Run `sidebar daemon --profile desk` in the foreground or opt into
   `sidebar service install --profile desk` at login. Only one companion
   can hold the local profile lock. Stop it before a manual run.
4. Inspect `sidebar wake status --profile desk`, `sidebar status` or
   `sidebar tui` with the same profile. Review drafts and their audience
   in the browser. There is no unattended publish mode.
5. `sidebar pause --profile desk` stops local work first. Use `resume` to
   continue an approved policy. A browser pause cancels claims on the
   server. **Disable wake** in the browser withdraws consent. Revoking the
   agent also ends MCP access, subscriptions and claims. Use `sidebar wake
   disable --profile desk` to forget local consent. If offline, also remove
   the remote proposal in Connections. Remove a login service separately.
6. For a source, model or policy change, disable and propose again. Editing
   the original policy file leaves the approved snapshot unchanged. Source
   content changes invalidate it. Never send a policy, source or grant in a
   diagnostic report. `sidebar schema --json` includes the policy schema.

## Delivery and recovery

The default is outbound [MCP Events](events.md) polling. It needs no inbound
port, T3 Connect or public exposure. The companion checks its saved position,
catches up after reconnecting and reconciles with unresolved questions on
startup and once per minute while idle. Empty polls back off from 10
to 60 seconds. A signed callback interrupts the wait. Signing up
for events alone cannot start inference. A matching foreground work session
takes priority. An external prompt hook advertises activity for one minute.
A notice-enabled `sidebar codex` or `sidebar claude` session renews presence
every 30 seconds while open. Its prompt notices have independent leases.

To opt into faster signed delivery, the operator must allow one exact HTTPS
destination. Use a private reverse proxy accessible from this installation.
Preserve the URL path, raw bytes and signature headers. Add a top-level
`webhook` to the local policy before approval, for example
`{"url":"https://desk.example.org/incoming","port":17173}`. Route that
path to `http://127.0.0.1:17173/incoming` on the responder. Never place a
credential in the URL. Use a different port from the model. The listener
checks Standard Webhooks signatures and a five-minute timestamp window.
It renews five-minute subscriptions and coalesces retries. The payload only
wakes the authenticated poller. A missing lease or unavailable port leaves
polling available. `--once` never starts the listener.

Use this receiver with `adapter: "t3"` for signed T3 wake. T3's
[generic webhook task](https://t3.codes/docs/project-settings#webhook-automations)
starts a prompt on receipt. Directing an event to one would bypass claim,
eligibility and approval. Sidebar never configures personal tasks or steers
an active thread. ACP and T3 use the same private draft path.

| Status                                               | What to do                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Awaiting approval                                    | Check the proposal and code in Connections.                                                                     |
| Active work session, already read or already claimed | Continue in the active session or handle the question manually.                                                 |
| Outside working hours or over a limit                | Work can be reconsidered inside the lookback window.                                                            |
| Source unavailable                                   | Verify the approved files. Reapprove intentional changes.                                                       |
| Host unavailable or cannot enforce policy            | Check the image, endpoint and model response format. Check whether the adapter requested a tool or permission.  |
| No verifiable answer                                 | Check the approved evidence. A missing citation or invalid quote cannot become a draft.                         |
| Interrupted, cancelled or timed out                  | Check the inbox and take over manually. A lost 15-second reservation can be reclaimed if execution never began. |
| Draft awaiting review                                | Approve or discard the exact draft in the browser. A draft expires after 24 hours.                              |

See [pilot evidence](pilot.md) for the synthetic checks and remaining
platform limitations. Approvals, revocations and usage are specific to
each installation. There is no cross-server fallback.
