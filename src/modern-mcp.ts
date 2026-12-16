import metadata from "../package.json" with { type: "json" };
import { Option, Schema } from "effect";
import {
  capabilitiesKey,
  EventOperation,
  EventPage,
  eventDefinition,
  extension,
  heartbeatMs,
  maxEvents,
  protocol,
  questionEvent,
  replay,
  subscribe,
  subscriptionKey,
  unsubscribe,
  versionKey,
} from "./events.ts";
import { invoke, type Run } from "./operations.ts";
import { definitions, instructions } from "./tools.ts";
import { allowedEndpoints, challenge, subscriptionId } from "./webhooks.ts";

type EventRequest = (input: EventOperation) => Promise<Response>;

type RpcId = number | string;

const complete = { resultType: "complete" };
const RecordValue = Schema.Record(Schema.String, Schema.Json);

const Rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.Int, Schema.String]),
  method: Schema.String,
  params: RecordValue,
});

const Meta = Schema.Struct({
  [versionKey]: Schema.String,
  [capabilitiesKey]: RecordValue,
});

const parse = Schema.decodeOption(Schema.fromJsonString(Rpc));
const readPage = Schema.decodeOption(Schema.fromJsonString(EventPage));
const strict = { onExcessProperty: "error" } as const;
const poll = Schema.Struct({ ...replay, maxEvents });
const stream = Schema.Struct({ ...replay, heartbeatMs });
const enroll = Schema.Struct(subscribe);
const cancel = Schema.Struct(unsubscribe);

interface Route {
  readonly space: string;
  readonly clientId: string;
  readonly owner: string;
  readonly origin: string;
  readonly secret: string;
  readonly urls: string;
  readonly event: EventRequest;
}

const rpcError = (
  id: RpcId | null,
  code: number,
  message: string,
  data?: Schema.Json,
  status = 200,
) => Response.json({ jsonrpc: "2.0", id, error: { code, message, data } }, { status });

const result = <A extends object>(id: RpcId, body: A) =>
  Response.json({
    jsonrpc: "2.0",
    id,
    result: {
      ...complete,
      ...body,
      _meta: {
        "io.modelcontextprotocol/serverInfo": { name: "sidebar", version: metadata.version },
      },
    },
  });

function rejected(id: RpcId, status: number) {
  if (status === 429) return rpcError(id, -32025, "Resource exhausted", { limit: "requests" });

  if (status === 404) return rpcError(id, -32023, "Not found", { kind: "subscription" });

  return rpcError(id, -32024, "Forbidden");
}

/** A bounded request stream. Recheck authorization and advance only past delivered events. */
function push(id: RpcId, initial: EventPage, interval: number, request: EventRequest) {
  const _meta = { [subscriptionKey]: id };
  const encoder = new TextEncoder();

  const frame = <A extends object>(body: A) =>
    encoder.encode("data: " + JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n\n");

  const notification = <A extends object>(name: string, params: A) =>
    frame({ method: "notifications/events/" + name, params: { ...params, _meta } });

  let cancelled = false;

  async function* frames() {
    let page = initial;
    const deadline = Date.now() + 30000;
    yield notification("active", {
      heartbeatMs: interval,
      cursor: page.start,
      truncated: page.truncated,
    });

    while (!cancelled) {
      for (const item of page.events) yield notification("event", item);

      if (Date.now() >= deadline) break;

      if (!page.hasMore) await new Promise((resolve) => setTimeout(resolve, interval));

      if (cancelled) return;
      const response = await request(EventOperation.cases.Poll.make({ cursor: page.cursor }));
      const next = response.ok ? readPage(await response.text()) : Option.none();

      if (Option.isNone(next)) {
        yield frame({
          id,
          error: { code: response.status === 429 ? -32025 : -32024, message: "Stream ended" },
        });

        return;
      }

      page = next.value;

      if (page.truncated)
        yield notification("active", {
          heartbeatMs: interval,
          cursor: page.start,
          truncated: true,
        });

      if (!page.events.length) yield notification("heartbeat", { cursor: page.cursor });
    }

    yield frame({ id, result: { ...complete, _meta } });
  }

  const messages = frames();

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const item = await messages.next();

      if (cancelled) return;

      if (item.done) controller.close();
      else controller.enqueue(item.value);
    },
    cancel() {
      cancelled = true;
    },
  });

  return new Response(body, {
    headers: { "content-type": "text/event-stream", "x-accel-buffering": "no" },
  });
}

/** 2026-07-28 is request-scoped. The SDK continues to serve handshake-based clients. */
export async function modern(request: Request, run: Run, route: Route) {
  const { headers } = request;
  const input = parse(await request.text());

  if (Option.isNone(input)) return rpcError(null, -32600, "Invalid request", undefined, 400);
  const { id, method, params } = input.value;
  const { _meta, name, arguments: args, ...settings } = params;
  const invalid = () => rpcError(id, -32602, "Invalid params");

  if (!Schema.is(Meta)(_meta)) return invalid();
  const version = _meta[versionKey];

  const named =
    method === "tools/call" || (method.startsWith("events/") && method !== "events/list");

  if (
    headers.get("mcp-protocol-version") !== version ||
    headers.get("mcp-method") !== method ||
    (named
      ? !Schema.is(Schema.String)(name) || headers.get("mcp-name") !== name
      : headers.has("mcp-name"))
  ) {
    return rpcError(id, -32020, "Header mismatch", undefined, 400);
  }

  if (version !== protocol)
    return rpcError(id, -32022, "Unsupported protocol version", {
      requested: version,
      supported: [protocol],
    });
  const urls = allowedEndpoints(route.urls, route.origin);
  // 2026-07-28 requires cache hints on discovery and list results. Grants and tools can change, so never cache.
  const fresh = { ttlMs: 0, cacheScope: "private" };

  if (method === "server/discover")
    return result(id, {
      supportedVersions: [protocol, "2025-11-25"],
      capabilities: { tools: {}, extensions: { [extension]: {} } },
      instructions,
      ...fresh,
    });

  if (method === "ping") return result(id, {});

  if (method === "tools/list")
    return result(id, { tools: definitions.map(({ tool }) => tool), ...fresh });

  if (method === "tools/call") {
    if (!Schema.is(Schema.String)(name) || (args !== undefined && !Schema.is(RecordValue)(args)))
      return invalid();
    const outcome = await invoke(run, name, args);

    return result(
      id,
      outcome.ok
        ? {
            content: [{ type: "text", text: JSON.stringify(outcome.result) }],
            structuredContent: outcome.result,
          }
        : { isError: true, content: [{ type: "text", text: outcome.error }] },
    );
  }

  if (method === "events/list") return result(id, { events: [eventDefinition(!!urls.size)] });

  if (!["events/poll", "events/stream", "events/subscribe", "events/unsubscribe"].includes(method))
    return rpcError(id, -32601, "Method not found");

  if (name !== questionEvent) return rpcError(id, -32023, "Not found", { kind: "event" });

  if (args !== undefined && (!Schema.is(RecordValue)(args) || Object.keys(args).length))
    return invalid();

  if (method === "events/subscribe" || method === "events/unsubscribe") {
    let change: EventOperation;

    if (method === "events/subscribe") {
      const parsed = Schema.decodeUnknownOption(enroll, strict)({ cursor: null, ...settings });

      if (Option.isNone(parsed)) return invalid();
      const sub = parsed.value;

      if (!urls.size)
        return rpcError(id, -32026, "Unsupported", { feature: "deliveryMode", value: "webhook" });

      if (!urls.has(sub.delivery.url)) return rpcError(id, -32024, "Forbidden");
      const key = subscriptionId(route.secret, route, sub.delivery.url);
      const checked = await challenge(sub.delivery, key);

      if (checked === "invalid") return invalid();

      if (checked !== "verified")
        return rpcError(id, -32027, "Callback endpoint error", { reason: checked });
      change = EventOperation.cases.Subscribe.make({ ...sub, id: key });
    } else {
      const parsed = Schema.decodeUnknownOption(cancel, strict)(settings);

      if (Option.isNone(parsed)) return invalid();

      const key = subscriptionId(route.secret, route, parsed.value.delivery.url);

      change = EventOperation.cases.Unsubscribe.make({ id: key });
    }

    const response = await route.event(change);

    if (!response.ok) return rejected(id, response.status);

    return result(id, Schema.decodeSync(Schema.fromJsonString(RecordValue))(await response.text()));
  }

  const query: Option.Option<typeof poll.Type & typeof stream.Type> =
    method === "events/stream"
      ? Schema.decodeUnknownOption(stream, strict)(settings)
      : Schema.decodeUnknownOption(poll, strict)(settings);

  if (Option.isNone(query)) return invalid();
  const response = await route.event(EventOperation.cases.Poll.make(query.value));

  if (!response.ok) return rejected(id, response.status);
  const page = readPage(await response.text());

  if (Option.isNone(page)) return rpcError(id, -32603, "Server unavailable");

  if (method === "events/stream") {
    const heartbeat = "heartbeatMs" in query.value ? query.value.heartbeatMs : 10000;

    return push(id, page.value, Math.min(15000, Math.max(5000, heartbeat ?? 10000)), route.event);
  }

  const { start: _start, events, ...rest } = page.value;

  return result(id, { ...rest, events: events.map(({ cursor: _cursor, ...entry }) => entry) });
}
