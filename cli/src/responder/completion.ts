import { Schema } from "effect";
import { refused } from "./draft.ts";
import type { Host } from "./policy.ts";

const fields = Schema.Record(Schema.String, Schema.Json);
const decode = Schema.decodeSync(Schema.fromJsonString(fields));
const none = Schema.optionalKey(Schema.Union([Schema.Null, Schema.Tuple([])]));

const chat = Schema.is(
  Schema.Struct({
    choices: Schema.Array(
      Schema.Struct({
        delta: Schema.Struct({
          tool_calls: none,
          function_call: none,
          role: Schema.optionalKey(Schema.Literal("assistant")),
          content: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
        finish_reason: Schema.optionalKey(Schema.NullOr(Schema.Literal("stop"))),
      }),
    ).check(Schema.isMaxLength(1)),
  }),
);

const message = Schema.is(
  Schema.Struct({
    type: Schema.Literals([
      "message_start",
      "message_delta",
      "message_stop",
      "content_block_start",
      "content_block_delta",
      "content_block_stop",
      "ping",
    ]),
    content_block: Schema.optionalKey(
      Schema.Struct({ type: Schema.Literals(["text", "thinking"]) }),
    ),
    delta: Schema.optionalKey(
      Schema.Struct({
        type: Schema.optionalKey(
          Schema.Literals(["text_delta", "thinking_delta", "signature_delta"]),
        ),
        stop_reason: Schema.optionalKey(Schema.NullOr(Schema.Literal("end_turn"))),
      }),
    ),
    message: Schema.optionalKey(Schema.Struct({ content: Schema.Tuple([]) })),
  }),
);

const item = Schema.Struct({ type: Schema.Literals(["message", "reasoning"]) });

const response = Schema.is(
  Schema.Struct({
    type: Schema.Literals([
      "response.created",
      "response.in_progress",
      "response.completed",
      "response.output_item.added",
      "response.output_item.done",
      "response.content_part.added",
      "response.content_part.done",
      "response.output_text.delta",
      "response.output_text.done",
      "response.reasoning_summary_part.added",
      "response.reasoning_summary_part.done",
      "response.reasoning_summary_text.delta",
      "response.reasoning_summary_text.done",
      "response.reasoning_text.delta",
      "response.reasoning_text.done",
    ]),
    item: Schema.optionalKey(item),
    response: Schema.optionalKey(Schema.Struct({ output: Schema.optionalKey(Schema.Array(item)) })),
  }),
);

/** Reject tool and permission frames before they can reach a full coding harness. */
export function textOnly(host: Host, input: string) {
  // The tool-free local peer decodes its single non-streaming completion directly.
  if (host.adapter === "local") return input;

  const accepts = {
    opencode: chat,
    "claude-agent-acp": message,
    "codex-acp": response,
    t3: response,
  }[host.adapter];

  const events = [];

  for (const frame of input.replaceAll("\r\n", "\n").split(/\n\n+/)) {
    const lines = frame.split("\n");

    const data = lines
      .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trim()] : []))
      .join("\n");

    if (!data) continue;

    if (data === "[DONE]") {
      events.push("data: [DONE]\n\n");
      continue;
    }

    const body = decode(data);

    if (!accepts(body)) throw refused();
    const label = Schema.is(Schema.String)(body.type) ? "event: " + body.type + "\n" : "";
    events.push(label + "data: " + JSON.stringify(body) + "\n\n");
  }

  if (!events.length) throw refused();

  return events.join("");
}
