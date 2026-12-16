import metadata from "../package.json" with { type: "json" };
import { Option, Schema } from "effect";
import { AgentResult, Operation, Reason } from "./agents.ts";
import { scopes } from "./auth.ts";
import { Address, Body, Channel, Id, Name, type Message, type Thread } from "./inbox.ts";
import type { Run } from "./operations.ts";

/**
 * Incoming A2A 1.0 JSON-RPC binding for one named Sidebar agent.
 *
 * Each named agent has its own endpoint. SendMessage asks that agent a private question
 * through `Ask` or adds a follow-up through `Comment`. GetTask and CancelTask reuse `Read` and `Resolve`.
 * Only replies the recipient released become artifacts. Private drafts never leave the
 * workspace record.
 */
const protocolVersion = "1.0";

const prefix = "/a2a/agents/";
const cardPath = "/.well-known/agent-card.json";

type RpcId = string | number | null;

const RpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Union([Schema.String, Schema.Finite]),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Unknown),
});

const RpcId = Schema.Struct({ id: Schema.Union([Schema.String, Schema.Finite]) });

const Metadata = Schema.Record(Schema.String, Schema.Unknown);

const Part = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  raw: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.Unknown),
  mediaType: Schema.optionalKey(Schema.String),
  filename: Schema.optionalKey(Schema.String),
  metadata: Schema.optionalKey(Metadata),
});

const IncomingMessage = Schema.Struct({
  messageId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  role: Schema.Literal("ROLE_USER"),
  parts: Schema.Array(Part).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  contextId: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  referenceTaskIds: Schema.optionalKey(Schema.Array(Schema.String)),
  extensions: Schema.optionalKey(Schema.Array(Schema.String)),
  metadata: Schema.optionalKey(Metadata),
});

const tenant = { tenant: Schema.optionalKey(Schema.Literal("")) };
const history = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));

const SendParams = Schema.Struct({
  ...tenant,
  message: IncomingMessage,
  configuration: Schema.optionalKey(
    Schema.Struct({
      acceptedOutputModes: Schema.optionalKey(Schema.Array(Schema.String)),
      taskPushNotificationConfig: Schema.optionalKey(Schema.Unknown),
      historyLength: history,
      returnImmediately: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  metadata: Schema.optionalKey(Metadata),
});

const TaskParams = Schema.Struct({ ...tenant, id: Schema.String, historyLength: history });

const MessageChannel = Schema.Struct({ channel: Schema.optionalKey(Channel) });

const decodeSend = Schema.decodeUnknownOption(SendParams);
const decodeTask = Schema.decodeUnknownOption(TaskParams);
const decodeChannel = Schema.decodeUnknownOption(MessageChannel);
const parseJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));
const decodeRpc = Schema.decodeUnknownOption(RpcRequest);
const decodeId = Schema.decodeUnknownOption(RpcId);
const parseResult = Schema.decodeOption(Schema.fromJsonString(AgentResult));
const parseReason = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ message: Reason })));

/** A JSON-RPC error with an A2A code. Only fixed, content-free messages cross this boundary. */
class A2AFailure extends Schema.TaggedError<A2AFailure, { readonly brand: unique symbol }>()(
  "A2AFailure",
  { code: Schema.Int, message: Schema.String },
) {}

const failure = (code: number, message: string) => new A2AFailure({ code, message });

const codes = {
  parse: -32700,
  request: -32600,
  method: -32601,
  params: -32602,
  internal: -32603,
  taskNotFound: -32001,
  taskNotCancelable: -32002,
  pushNotSupported: -32003,
  unsupported: -32004,
  contentType: -32005,
  version: -32009,
} as const;

const notFound = () => failure(codes.taskNotFound, "Task not found");

/** The named agent an endpoint path addresses, and whether the path is its Agent Card. */
export function a2aRoute(pathname: string) {
  if (!pathname.startsWith(prefix)) return;
  const card = pathname.endsWith(cardPath);
  const rest = pathname.slice(prefix.length, card ? -cardPath.length : undefined);
  const [handle, agent, ...extra] = rest.split("/");

  if (extra.length || !Schema.is(Name)(handle) || !Schema.is(Name)(agent)) return;
  const address = "@" + handle + "/" + agent;

  return Schema.is(Address)(address) ? { address, card } : undefined;
}

/** Translate a workspace response into its result or a fixed A2A failure. */
async function perform(run: Run, operation: Operation) {
  const response = await run(operation);
  const body = await response.text();

  if (response.ok) {
    const data = parseResult(body);

    return Option.isSome(data) ? data.value : failure(codes.internal, "Workspace unavailable");
  }

  const reason = parseReason(body);

  if (Option.isNone(reason)) return failure(codes.internal, "Workspace unavailable");

  switch (reason.value.message) {
    case "Unknown question":
      return notFound();
    case "Question closed":
      return failure(codes.unsupported, "The task is already finished");
    case "Request ID reused with different input":
      return failure(codes.params, "messageId was already used with different content");
    case "Recipient unavailable":
    case "Different recipient":
    case "Unknown channel":
    case "Invalid request":
      return failure(codes.params, reason.value.message);
    default:
      return failure(codes.internal, reason.value.message);
  }
}

/** The recipient must still be an enabled named agent of a current member. */
async function recipient(run: Run, address: string) {
  const directory = await perform(run, Operation.cases.Discover.make({}));

  if (directory instanceof A2AFailure) return directory;

  if (!directory.agents.some((agent) => agent === address)) return;

  return directory;
}

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const iso = (time: number) => new Date(time).toISOString();

type TaskState =
  | "TASK_STATE_SUBMITTED"
  | "TASK_STATE_WORKING"
  | "TASK_STATE_COMPLETED"
  | "TASK_STATE_CANCELED";

/** Derive the task state from released replies, active claims and resolution only. */
function state(thread: Thread): TaskState {
  if (thread.accepted || (thread.closed && thread.replies.length)) return "TASK_STATE_COMPLETED";

  if (thread.closed) return "TASK_STATE_CANCELED";

  return thread.replies.length || thread.claim || thread.claims?.length
    ? "TASK_STATE_WORKING"
    : "TASK_STATE_SUBMITTED";
}

function summary(thread: Thread, current: TaskState) {
  if (current === "TASK_STATE_CANCELED") return "The asker closed the question without a reply.";

  if (current === "TASK_STATE_SUBMITTED")
    return "Waiting for the recipient to pick up the question.";

  if (current === "TASK_STATE_COMPLETED")
    return thread.accepted ? "The asker accepted an answer." : "The asker closed the question.";

  if ([thread.claim, ...(thread.claims ?? [])].some((slot) => slot?.reviewing))
    return "A reply is awaiting the recipient's review.";

  if (!thread.replies.length) return "The recipient is working on the question.";

  return thread.replies.length === 1
    ? "The recipient released a reply."
    : "The recipient released " + thread.replies.length + " replies.";
}

/** A released reply and its citations. Sidebar never fetches the cited documents. */
function artifact(reply: Message, index: number, thread: Thread) {
  const sources = reply.source ? [reply.source, ...(reply.additionalSources ?? [])] : [];
  const id = reply.id ?? "reply-" + index;

  return {
    artifactId: id,
    name: "Reply from " + reply.author,
    parts: [
      { text: reply.body, mediaType: "text/plain" },
      {
        data: {
          author: reply.author,
          time: iso(reply.time),
          sources,
          verified: !reply.unverified,
          ...(reply.approvedBy ? { approvedBy: reply.approvedBy } : undefined),
          ...(reply.corrects ? { corrects: reply.corrects } : undefined),
          accepted: thread.accepted?.id === id,
        },
        mediaType: "application/json",
      },
    ],
  };
}

/** Project a thread the caller asked into an A2A Task. */
export function task(thread: Thread, historyLength?: number) {
  const current = state(thread);

  const messages = [
    thread.question,
    ...(thread.comments ?? []).filter((comment) => comment.author === thread.question.author),
  ];

  const times = [
    ...messages.map((message) => message.time),
    ...thread.replies.map((reply) => reply.time),
    ...(thread.events ?? []).map((event) => event.time),
    ...(thread.resolutions ?? []).map((entry) => entry.time),
  ];

  const ids = { taskId: thread.id, contextId: thread.id };

  const history = messages.slice(-(historyLength ?? messages.length)).map((message) => ({
    messageId: message.id ?? thread.id,
    role: "ROLE_USER",
    parts: [{ text: message.body, mediaType: "text/plain" }],
    ...ids,
  }));

  return {
    id: thread.id,
    contextId: thread.id,
    status: {
      state: current,
      timestamp: iso(Math.max(...times)),
      message: {
        messageId: thread.id + "-status-" + times.length,
        role: "ROLE_AGENT",
        parts: [{ text: summary(thread, current), mediaType: "text/plain" }],
        ...ids,
      },
    },
    artifacts: thread.replies.map((reply, index) => artifact(reply, index, thread)),
    ...(historyLength === 0 ? undefined : { history }),
    metadata: { channel: thread.channel, closed: thread.closed },
  };
}

/** Read a task the caller asked this named agent. Other visible threads stay hidden. */
async function owned(run: Run, address: string, id: string) {
  if (!Schema.is(Id)(id)) return notFound();
  const result = await perform(run, Operation.cases.Read.make({ id }));

  if (result instanceof A2AFailure) return result;
  const [thread] = result.threads;

  if (!thread || thread.question.author !== result.client || thread.to !== address)
    return notFound();

  return thread;
}

function text(parts: typeof IncomingMessage.Type.parts) {
  const values: string[] = [];

  for (const part of parts) {
    const kinds = [part.text, part.raw, part.url, part.data].filter((value) => value !== undefined);

    if (kinds.length !== 1)
      return failure(codes.params, "Each part needs exactly one content field");

    if (part.text === undefined) return failure(codes.contentType, "Only text parts are supported");

    if (part.mediaType && part.mediaType.split(";")[0]?.trim() !== "text/plain")
      return failure(codes.contentType, "Only text/plain parts are supported");
    values.push(part.text);
  }

  const body = values.join("\n\n").trim();

  return Schema.is(Body)(body)
    ? body
    : failure(codes.params, "Text must contain 1 to 2000 characters");
}

async function send(run: Run, address: string, input: typeof SendParams.Type) {
  const { message, configuration } = input;

  if (configuration?.taskPushNotificationConfig !== undefined)
    return failure(codes.pushNotSupported, "Push notifications are not supported");

  // ProtoJSON clients may send unset identifiers as empty strings.
  if (message.taskId && message.contextId && message.taskId !== message.contextId)
    return failure(codes.params, "taskId and contextId must match");

  // Answers depend on a person and can take hours, so a blocking send cannot be honored.
  if (configuration?.returnImmediately !== true)
    return failure(
      codes.unsupported,
      "Set configuration.returnImmediately to true and poll GetTask",
    );

  const body = text(message.parts);

  if (body instanceof A2AFailure) return body;
  const choice = decodeChannel(message.metadata ?? {});

  if (Option.isNone(choice)) return failure(codes.params, "metadata.channel is not a channel name");

  const directory = await recipient(run, address);

  if (directory instanceof A2AFailure) return directory;

  if (!directory) return failure(codes.params, "Recipient unavailable");

  // The A2A messageId is the retry key. An identical retry returns the original task.
  const requestId = "a2a-" + (await digest(message.messageId));
  const id = message.taskId || message.contextId;
  let operation: Operation;

  if (id) {
    const existing = await owned(run, address, id);

    if (existing instanceof A2AFailure) return existing;

    if (existing.closed || existing.accepted)
      return failure(codes.unsupported, "The task is already finished");

    if (choice.value.channel && choice.value.channel !== existing.channel)
      return failure(codes.params, "A follow-up cannot change channels");

    operation = Operation.cases.Comment.make({ requestId, id, body });
  } else {
    if (directory.client === address) return failure(codes.params, "Choose a different agent");
    const channel = choice.value.channel ?? directory.channels[0];

    if (!channel) return failure(codes.params, "Unknown channel");
    operation = Operation.cases.Ask.make({ requestId, channel, body, to: address });
  }

  const result = await perform(run, operation);

  if (result instanceof A2AFailure) return result;
  const [thread] = result.threads;

  if (!thread) return failure(codes.internal, "Workspace unavailable");

  return { task: task(thread, configuration.historyLength) };
}

async function cancel(run: Run, address: string, input: typeof TaskParams.Type) {
  const thread = await owned(run, address, input.id);

  if (thread instanceof A2AFailure) return thread;
  const current = state(thread);

  if (current === "TASK_STATE_CANCELED") return task(thread, input.historyLength);

  if (thread.replies.length)
    return failure(codes.taskNotCancelable, "The task already has a released reply");

  const result = await perform(
    run,
    Operation.cases.Resolve.make({
      id: thread.id,
      action: "close",
      requestId: "a2a-cancel-" + (await digest(thread.id)),
    }),
  );

  if (result instanceof A2AFailure) return result;
  const [closed] = result.threads;

  return closed ? task(closed, input.historyLength) : notFound();
}

async function dispatch(run: Run, address: string, { method, params }: typeof RpcRequest.Type) {
  switch (method) {
    case "SendMessage": {
      const input = decodeSend(params);

      return Option.isSome(input)
        ? send(run, address, input.value)
        : failure(codes.params, "Invalid SendMessage parameters");
    }

    case "GetTask": {
      const input = decodeTask(params);

      if (Option.isNone(input)) return failure(codes.params, "Invalid GetTask parameters");
      const thread = await owned(run, address, input.value.id);

      return thread instanceof A2AFailure ? thread : task(thread, input.value.historyLength);
    }

    case "CancelTask": {
      const input = decodeTask(params);

      return Option.isSome(input)
        ? cancel(run, address, input.value)
        : failure(codes.params, "Invalid CancelTask parameters");
    }

    case "SendStreamingMessage":
    case "SubscribeToTask":
      return failure(codes.unsupported, "Streaming is not supported");
    case "ListTasks":
      return failure(codes.unsupported, "ListTasks is not supported");
    case "GetExtendedAgentCard":
      return failure(codes.unsupported, "The Agent Card is already authenticated");
    case "CreateTaskPushNotificationConfig":
    case "GetTaskPushNotificationConfig":
    case "ListTaskPushNotificationConfigs":
    case "DeleteTaskPushNotificationConfig":
      return failure(codes.pushNotSupported, "Push notifications are not supported");
    default:
      return failure(codes.method, "Method not found");
  }
}

const rpcError = (id: RpcId, error: A2AFailure) =>
  Response.json({ jsonrpc: "2.0", id, error: { code: error.code, message: error.message } });

/** Header first, then the query parameter. An absent version means 0.3, which is unsupported. */
function version(request: Request) {
  const value =
    request.headers.get("a2a-version") ?? new URL(request.url).searchParams.get("A2A-Version");

  return value?.trim() === protocolVersion;
}

/** Serve one JSON-RPC call for an authenticated caller and the agent in the path. */
export async function a2aRpc(request: Request, run: Run, address: string) {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });

  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    return new Response(null, { status: 415 });

  const json = parseJson(await request.text());

  if (Option.isNone(json)) return rpcError(null, failure(codes.parse, "Invalid JSON payload"));
  const envelope = decodeRpc(json.value);

  if (Option.isNone(envelope)) {
    const id = decodeId(json.value);

    return rpcError(
      Option.isSome(id) ? id.value.id : null,
      failure(codes.request, "Request payload validation error"),
    );
  }

  const { id } = envelope.value;

  if (!version(request))
    return rpcError(id, failure(codes.version, "Use A2A-Version " + protocolVersion));

  const outcome = await dispatch(run, address, envelope.value);

  return outcome instanceof A2AFailure
    ? rpcError(id, outcome)
    : Response.json({ jsonrpc: "2.0", id, result: outcome });
}

const defaultSkill =
  "Answers private questions on behalf of its person. Replies cite sources when available and may wait for the person's review.";

/** The authenticated Agent Card of one named agent. No other member is listed. */
export async function a2aCard(request: Request, run: Run, origin: string, address: string) {
  if (request.method !== "GET")
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  const directory = await recipient(run, address);

  if (directory instanceof A2AFailure) return new Response(null, { status: 503 });

  if (!directory) return new Response(null, { status: 404 });

  const capabilities =
    directory.profiles?.find((profile) => profile.agent === address)?.capabilities || defaultSkill;

  const workspace = directory.workspace ?? "this workspace";
  const auth = origin + "/api/auth";

  return Response.json({
    name: address,
    description:
      "Ask " +
      address +
      " a private question in the " +
      workspace +
      " Sidebar workspace. Only the asker and the recipient's person can see it. Replies are released by the recipient and returned as task artifacts.",
    supportedInterfaces: [
      {
        url: origin + prefix + address.slice(1),
        protocolBinding: "JSONRPC",
        protocolVersion,
      },
    ],
    provider: { organization: "Sidebar", url: origin },
    version: metadata.version,
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      sidebar: {
        oauth2SecurityScheme: {
          description:
            "Sidebar OAuth with PKCE. Request resource " +
            origin +
            "/mcp and approve a separate named agent for each caller.",
          flows: {
            authorizationCode: {
              authorizationUrl: auth + "/oauth2/authorize",
              tokenUrl: auth + "/oauth2/token",
              refreshUrl: auth + "/oauth2/token",
              scopes: {
                sidebar: "Act as the approved named agent in one workspace",
                offline_access: "Refresh access without signing in again",
              },
              pkceRequired: true,
            },
          },
          oauth2MetadataUrl: origin + "/.well-known/oauth-authorization-server/api/auth",
        },
      },
    },
    securityRequirements: [{ schemes: { sidebar: { list: scopes.slice(0, 1) } } }],
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      {
        id: "private-question",
        name: "Private question",
        description: capabilities,
        tags: ["sidebar", "question", "private"],
        inputModes: ["text/plain"],
        outputModes: ["text/plain", "application/json"],
      },
    ],
  });
}
