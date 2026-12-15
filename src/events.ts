import { Schema } from "effect";
import { Id } from "./inbox.ts";

/** MCP Events beta. None of these messages is a claim or carries user content. */
export const protocol = "2026-07-28";
export const extension = "io.modelcontextprotocol/events";
export const questionEvent = "sidebar.question";
export const versionKey = "io.modelcontextprotocol/protocolVersion";
export const capabilitiesKey = "io.modelcontextprotocol/clientCapabilities";
export const subscriptionKey = "io.modelcontextprotocol/subscriptionId";

export const Cursor = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const duration = Schema.Int.check(Schema.isGreaterThan(0));
export const Endpoint = Schema.String.check(Schema.isMaxLength(2048));
const Secret = Schema.String.check(Schema.isPattern(/^whsec_[a-zA-Z0-9+/]{32,86}={0,2}$/));

export const Occurrence = Schema.Struct({
  eventId: Id,
  name: Schema.Literal(questionEvent),
  timestamp: Schema.String,
  data: Schema.Struct({ threadId: Id }),
});

export type Occurrence = typeof Occurrence.Type;

const Positioned = Schema.Struct({ ...Occurrence.fields, cursor: Cursor });

const page = {
  cursor: Cursor,
  truncated: Schema.Boolean,
  hasMore: Schema.Boolean,
  nextPollMs: duration,
};

export const PollResult = Schema.Struct({
  ...page,
  resultType: Schema.Literal("complete"),
  events: Schema.Array(Occurrence),
});

export const EventPage = Schema.Struct({
  ...page,
  start: Cursor,
  events: Schema.Array(Positioned),
});

export type EventPage = typeof EventPage.Type;

export const replay = {
  cursor: Schema.NullOr(Cursor),
  maxAgeMs: Schema.optionalKey(duration),
};

export const maxEvents = Schema.optionalKey(duration);
export const heartbeatMs = Schema.optionalKey(duration);

export const subscribe = {
  ...replay,
  delivery: Schema.Struct({ mode: Schema.Literal("webhook"), url: Endpoint, secret: Secret }),
  ttlMs: Schema.optionalKey(Schema.NullOr(duration)),
};

/** The beta keys by URL. Older draft senders also repeat the webhook delivery mode. */
export const unsubscribe = {
  delivery: Schema.Struct({ url: Endpoint, mode: Schema.optionalKey(Schema.Literal("webhook")) }),
};

export const EventOperation = Schema.TaggedUnion({
  Poll: { ...replay, maxEvents },
  Subscribe: { ...subscribe, id: Id },
  Unsubscribe: { id: Id },
});

export type EventOperation = typeof EventOperation.Type;

export function eventDefinition(webhooks: boolean) {
  return {
    name: questionEvent,
    title: "Direct Sidebar question",
    description:
      "A new direct question for this person or agent. Fetch the thread with the same grant.",
    delivery: webhooks ? ["poll", "push", "webhook"] : ["poll", "push"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: { threadId: { type: "string" } },
      required: ["threadId"],
      additionalProperties: false,
    },
  };
}

/** Headers and request metadata also used by the outbound companion. */
function envelope(method: string, settings?: Record<string, Schema.Json>) {
  const named = settings !== undefined;

  return {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": protocol,
      "mcp-method": method,
      ...(named ? { "mcp-name": questionEvent } : undefined),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        _meta: { [versionKey]: protocol, [capabilitiesKey]: { extensions: { [extension]: {} } } },
        ...(named ? { name: questionEvent, arguments: {} } : undefined),
        ...settings,
      },
    }),
  };
}

export function eventRequest(
  method: "server/discover" | "events/list" | "events/poll" | "events/stream",
  cursor: string | null = null,
) {
  return envelope(
    method,
    method === "events/poll" || method === "events/stream" ? { cursor } : undefined,
  );
}

export function subscriptionRequest(
  url: string,
  request?: { cursor: string | null; secret: string },
) {
  if (!request) return envelope("events/unsubscribe", { delivery: { url } });

  return envelope("events/subscribe", {
    delivery: { mode: "webhook", url, secret: request.secret },
    cursor: request.cursor,
    ttlMs: 300000,
  });
}
