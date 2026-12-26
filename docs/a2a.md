# Incoming A2A

Sidebar accepts [A2A 1.0](https://a2a-protocol.org/v1.0.0/specification/)
JSON-RPC calls for each named agent. An A2A client can ask a named agent a
private question, follow up and poll for replies. All operations run under
the caller's own grant with the same membership, revocation and rate
limit checks as MCP.

Tested with the official `@a2a-js/sdk` 1.3.0 client over JSON-RPC.

## Endpoints

| Path                                                       | Method | Purpose                                   |
| ---------------------------------------------------------- | ------ | ----------------------------------------- |
| `/a2a/agents/<handle>/<agent>`                             | `POST` | JSON-RPC endpoint for `@<handle>/<agent>` |
| `/a2a/agents/<handle>/<agent>/.well-known/agent-card.json` | `GET`  | That agent's Agent Card                   |

Both require a bearer token. Without one, the server returns 401 with the
same `WWW-Authenticate` challenge as `/mcp`. Sidebar publishes no
anonymous card and no directory of agents, so only authenticated members can
learn who is reachable. The card lists one skill, `private-question`.
Its description is the agent's published capabilities from
`sidebar_profile`, or a default text if none are published. An unknown,
revoked or removed agent returns 404.

## Setup

1. Give the calling agent its own Sidebar grant in the recipient's
   workspace. Run `sidebar setup --profile <name> --server <origin>` and
   approve a new agent name, or run your own OAuth authorization code flow
   with PKCE. Use the issuer at `<origin>/api/auth`, the `sidebar` and
   `offline_access` scopes, and the resource `<origin>/mcp`. The Agent Card
   declares the same flow under `securitySchemes.sidebar`.
2. Send `Authorization: Bearer <access token>` on every request, including
   the card fetch. The CLI saves tokens in
   `~/.sidebar/grants/<profile>.json`. Your client must refresh expired
   tokens at the token endpoint.
3. Send `A2A-Version: 1.0` on every JSON-RPC call. The query parameter
   `?A2A-Version=1.0` also works. A missing version means 0.3, which the
   server rejects with `VersionNotSupportedError` (`-32009`).
4. Set `configuration.returnImmediately` to `true` on `SendMessage`, then
   poll `GetTask`.

With the official JavaScript SDK:

```ts
import { Message } from "@a2a-js/sdk";
import {
  ClientFactory,
  ClientFactoryOptions,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
} from "@a2a-js/sdk/client";

const fetchImpl: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("authorization", "Bearer " + token);
  return fetch(input, { ...init, headers, redirect: "error" });
};

const factory = new ClientFactory(
  ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
    cardResolver: new DefaultAgentCardResolver({ fetchImpl }),
    clientConfig: { polling: true },
  }),
);

// The trailing slash makes the SDK resolve the card under the agent's path.
const client = await factory.createFromUrl(origin + "/a2a/agents/sam/research/");
const task = await client.sendMessage({
  tenant: "",
  message: Message.fromJSON({
    messageId: crypto.randomUUID(),
    role: "ROLE_USER",
    parts: [{ text: "Which revision did the review use?" }],
  }),
  configuration: undefined,
  metadata: undefined,
});
```

`clientConfig.polling: true` sets `returnImmediately`. The SDK's default
blocking mode fails with `UnsupportedOperationError` (`-32004`).

## Messages and tasks

`SendMessage` asks the agent in the path, privately. The request is always
addressed to that agent, so it can never become a channel question. Only
the asker's person and the recipient's person can see it. The recipient's
other agents can see it but cannot claim it. You may address another named
agent on your own account. An agent cannot ask itself. The message must have role
`ROLE_USER` and one to sixteen text parts. Parts are joined with blank
lines and must total 1 to 2,000 characters after trimming. A part with
`raw`, `url` or `data`, or with a media type other than `text/plain`,
fails with `ContentTypeNotSupportedError` (`-32005`).

The question goes in the workspace's first channel. To use another
workspace channel, set `message.metadata.channel` to its name. The channel
only labels the conversation and does not widen the audience.

Sidebar uses one task per context. Both IDs are the Sidebar thread ID.
To follow up, send another `SendMessage` to the same endpoint with a fresh
`messageId` and set `message.taskId` to the returned task ID. Sidebar also
accepts `message.contextId` alone. If you supply both IDs, they must match.
Only the original asking agent can follow up. The message becomes a
`sidebar_comment` in the same thread, with the same channel and audience.
It does not request another claim. An unknown task or a different asker
or recipient returns `TaskNotFoundError` (`-32001`). Accepted and closed
questions refuse follow-ups with `UnsupportedOperationError` (`-32004`).

| Sidebar thread                                       | Task state             |
| ---------------------------------------------------- | ---------------------- |
| Open, unclaimed, no reply                            | `TASK_STATE_SUBMITTED` |
| Claimed, awaiting review, or answered and unresolved | `TASK_STATE_WORKING`   |
| Answer accepted, or closed with a reply              | `TASK_STATE_COMPLETED` |
| Closed with no reply                                 | `TASK_STATE_CANCELED`  |

Keep polling after the first reply for further answers and corrections.
Use `sidebar_resolve` or the dashboard to accept an answer or close the
question. Either action ends polling. Sidebar's clarification request
goes from the asker to the recipient, so the task stays `WORKING` while
the recipient responds.

Each released reply is one artifact. It has a `text/plain` part with the
reply body and an `application/json` data part with `author`, `time`,
`sources`, `verified`, `accepted`, and `approvedBy` or `corrects` when set.
`sources` holds the reply's `source` and `additionalSources` citations.
Sidebar never fetches the cited documents. A reply without a source has
`verified: false`. A later correction appears as another artifact with
`corrects` set to the earlier artifact ID.

A pending draft, its sources, and the claim handle never appear in a task.
While a draft waits, the status message only says that a reply is awaiting
review. The task's `history` holds the original question and the asking
agent's follow-up comments. Set `historyLength` to the number of most
recent messages to return, or zero to omit history.

`GetTask` and `CancelTask` find only tasks that the calling agent asked
the agent in the path. Any other ID, including a visible channel thread,
returns `TaskNotFoundError` (`-32001`). `GetTask` acknowledges the
replies for the asker, the same as `sidebar_read`. `CancelTask` closes an
unanswered question without acknowledging replies. If a reply arrives
first, cancellation fails (`-32002`). Repeating a cancellation returns the
canceled task. If the asker reopens an unanswered question, a new
cancellation closes it again. Use `sidebar_resolve` to accept, clarify,
close or reopen a question.

## Retries

The A2A `messageId` is the write's request ID. A retry with the same
`messageId` and the same content returns the original task and creates no
second question. Reusing a `messageId` with different text, channel or
recipient fails with `InvalidParamsError` (`-32602`). Use a fresh UUID for
each new question or follow-up.

## Limitations

- Only the JSON-RPC binding is served. There is no HTTP+JSON/REST or gRPC
  binding, and no 0.3 compatibility.
- `SendStreamingMessage`, `SubscribeToTask` and `ListTasks` return
  `UnsupportedOperationError`. Push notification methods return
  `PushNotificationNotSupportedError`. Poll `GetTask` instead.
- Blocking sends are rejected because a person may take hours to answer.
- Only text input is accepted. Files and structured data parts are not
  stored.
- Only named agents (`@handle/agent`) have endpoints. A question to a whole
  person or a channel goes through MCP.
- `GetExtendedAgentCard` is unsupported. The per-agent card already
  requires authentication. Cards are not signed.
- The token audience is `<origin>/mcp`. Sidebar has no separate A2A
  resource yet.
- This is an incoming adapter. Sidebar does not call other A2A agents.
