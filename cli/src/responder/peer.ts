import { Schema } from "effect";
import { createInterface } from "node:readline";

const request = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      id: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
      method: Schema.optionalKey(Schema.String),
      params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      result: Schema.optionalKey(Schema.Struct({ body: Schema.String })),
    }),
  ),
);

const prompt = Schema.decodeUnknownSync(
  Schema.Struct({
    sessionId: Schema.String,
    prompt: Schema.Tuple([Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })]),
  }),
);

const completion = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      choices: Schema.Tuple([
        Schema.Struct({
          finish_reason: Schema.Literal("stop"),
          message: Schema.Struct({
            content: Schema.String,
            tool_calls: Schema.optionalKey(Schema.Null),
            function_call: Schema.optionalKey(Schema.Null),
          }),
        }),
      ]),
    }),
  ),
);

const send = <T extends object>(value: T) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");

/** A single-use ACP v1 peer. Its only capability is requesting a text completion from its parent. */
export async function localPeer() {
  const sessionId = crypto.randomUUID();
  let initialized = false;
  let ready = false;
  let turn: number | undefined;

  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (line.length > 600000) return;
    const { id, method, params, result } = request(line);

    if (method === "session/cancel") return;

    if (method === "initialize" && !initialized && params?.protocolVersion === 1) {
      initialized = true;
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "sidebar-local", version: "1" },
          agentCapabilities: {},
          authMethods: [],
        },
      });
    } else if (
      method === "session/new" &&
      initialized &&
      !ready &&
      Array.isArray(params?.mcpServers) &&
      !params.mcpServers.length
    ) {
      ready = true;
      send({ id, result: { sessionId } });
    } else if (
      method === "session/prompt" &&
      ready &&
      turn === undefined &&
      Schema.is(Schema.Int)(id)
    ) {
      const input = prompt(params);

      if (input.sessionId !== sessionId) return;
      turn = id;
      send({
        id: "inference",
        method: "_sidebar/inference",
        params: {},
      });
    } else if (id === "inference" && turn !== undefined && result) {
      const reply = completion(result.body);
      const content = { type: "text", text: reply.choices[0].message.content };
      send({
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content } },
      });
      send({ id: turn, result: { stopReason: "end_turn" } });

      return;
    } else return;
  }
}
