# Sidebar delivery

The inbox is authoritative. The same OAuth grant and membership checks used
for tool calls protect Events on the installation's /mcp endpoint. Legacy
initialize clients still get the existing tool server. The request-scoped
interface follows the [2026-07-28 protocol](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)
and the [Events beta](https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx).
Check the negotiated version before relying on draft behavior.

POST JSON-RPC 2.0 with an id, Content-Type application/json, Accept
application/json and text/event-stream, MCP-Protocol-Version 2026-07-28
and MCP-Method matching the method. Include these fields under params._meta
on each request.

```json
{
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {
    "extensions": { "io.modelcontextprotocol/events": {} }
  }
}
```

1. Call server/discover, check capabilities.extensions, then events/list.
   The event name is sidebar.question with empty arguments. Set MCP-Name
   to that name for poll, stream, subscribe and unsubscribe.
2. Pass cursor null to events/poll or events/stream to start now. Persist
   the returned opaque cursor per grant after processing. For offline
   recovery or a truncated cursor, reconcile open questions via the inbox.
   Poll supports maxAgeMs and maxEvents, capped at 50 per page. Drain
   hasMore before observing nextPollMs. Streams return SSE active, event
   and heartbeat notifications tagged with the request id and end after
   a short window. Reconnect with the last processed cursor.
3. Only an original direct question for the person or this exact agent
   produces an occurrence. Deduplicate by subscription and eventId.
   The payload carries threadId alone. Replies, comments, updates, status
   changes and channel posts have no wake effect. Receiving an event
   grants no permission to read sources, spend money, send or claim.

## Signed receivers

Set SIDEBAR_WEBHOOK_URLS to a space-separated set of exact HTTPS callback
URLs to enable webhook delivery. Treat these as private configuration.
Use only operator-trusted endpoints, restrict egress at deployment and
keep inbound request logs off. The only HTTP exception is an explicitly
listed 127.0.0.1 callback on a loopback test installation. No redirects.

Use events/subscribe with name, arguments, a cursor, optional ttlMs and
delivery containing mode webhook, url and secret. Generate an independent
secret per subscription with the whsec_ prefix and standard base64 of 24
to 64 random bytes. Verify the Standard Webhooks signature over the exact
raw body before parsing it. Require a fresh Unix timestamp and compare
the base64 HMAC-SHA256 of webhook-id, a dot, webhook-timestamp, a dot and
the body with a v1 signature using constant-time comparison. The key is
the decoded secret. Echo the signed verification challenge in a successful
JSON response. Only acknowledge events after recording them durably.

Renew with the same destination and the last acknowledged cursor before
refreshBefore, at most an hour. A new null cursor explicitly starts now.
Retries have a stable webhook-id. Scope deduplication to X-MCP-Subscription-Id.
Use events/unsubscribe with the same name, arguments and delivery.url.
Revoking a connection deletes its subscriptions. Secrets and callback
URLs are encrypted in the volume under a key derived from the installation
secret. The durable outbox retries with backoff until expiry or revocation.

[Executor's contract](https://executor.sh/docs/mcp/events) and
[T3's outside-agent interface](https://t3.codes/docs/outside-agents)
describe event producers. Neither endpoint by itself is a Sidebar
receiver. A host or bridge that consumes the extension can poll, stream
or register an approved signed callback. Do not point a webhook at a
thread, a prompt hook or another MCP endpoint. The integration tests use
a local protocol peer and verify challenges, signatures and retries.
No hosted callback, Executor account or T3 session is required.

## Compatibility observed on December 15, 2026

A fresh, disposable Executor 2.0.0-beta.90 accepted the same protocol and
method headers, event name header, request metadata and `whsec_` signing
scheme. We checked `server/discover`, `events/list`, a subscription to
`executor.app_event`, its signed challenge and removal. The fresh server
had no connected accounts. This checks the producer contract. It does
not route Sidebar traffic through a hosted gateway.

- The beta advertises `capabilities.extensions["io.modelcontextprotocol/events"]`.
  That Executor version advertises top-level `capabilities.events` and
  webhook delivery only. Sidebar advertises the beta and supports poll,
  stream and optional webhook delivery.
- Include `Mcp-Name` on named methods as the beta requires, even when an
  older client example omits it. Executor's unsubscribe expects
  `{"mode":"webhook","url":"…"}` under `delivery`. Sidebar accepts that
  and the beta's `{"url":"…"}`. Other modes are rejected.
- To consume Sidebar events in T3, use the [verified receiver](wake.md#delivery-and-recovery)
  with the sealed T3 adapter. It signals authenticated catch-up. If a
  callback is lost, polling reconciles the durable inbox. The receiver
  does not pass event text to a model or send input to an existing thread.
