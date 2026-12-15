import { draft } from "./companion.ts";

/** Synthetic text-only streaming responses. These contain no prompts, links or project content. */
export function completionStream(path: string) {
  const now = Math.floor(Date.now() / 1000);
  const model = "sidebar-local";
  const data = <T extends object>(payload: T) => "data: " + JSON.stringify(payload) + "\n\n";

  const event = <T extends object>(type: string, body: T) =>
    "event: " + type + "\n" + data({ type, ...body });

  if (path === "/v1/messages") {
    const tokens = { input_tokens: 10, output_tokens: 20 };

    return [
      event("message_start", {
        message: {
          id: "msg_123",
          type: "message",
          role: "assistant",
          content: [],
          model,
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 10,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
      }),
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: draft } }),
      event("content_block_stop", { index: 0 }),
      event("message_delta", {
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: tokens,
      }),
      event("message_stop", {}),
    ].join("");
  }

  if (path === "/v1/responses") {
    const response = {
      id: "resp_01",
      object: "response",
      created_at: now,
      status: "in_progress",
      model,
      output: [],
    };

    const item = {
      id: "msg_01",
      type: "message",
      role: "assistant",
      status: "in_progress",
      content: [],
    };

    const part = { type: "output_text", text: draft, annotations: [] };
    const done = { ...item, status: "completed", content: [part] };
    const indices = { output_index: 0, content_index: 0, item_id: item.id };

    return [
      event("response.created", { sequence_number: 0, response }),
      event("response.in_progress", { sequence_number: 1, response }),
      event("response.output_item.added", { sequence_number: 2, output_index: 0, item }),
      event("response.content_part.added", {
        sequence_number: 3,
        ...indices,
        part: { ...part, text: "" },
      }),
      event("response.output_text.delta", { sequence_number: 4, ...indices, delta: draft }),
      event("response.output_text.done", { sequence_number: 5, ...indices, text: draft }),
      event("response.content_part.done", { sequence_number: 6, ...indices, part }),
      event("response.output_item.done", { sequence_number: 7, output_index: 0, item: done }),
      event("response.completed", {
        sequence_number: 8,
        response: {
          ...response,
          status: "completed",
          output: [done],
          usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
        },
      }),
    ].join("");
  }

  const meta = { id: "chatcmpl-1", object: "chat.completion.chunk", created: now, model };

  return [
    data({
      ...meta,
      choices: [{ index: 0, delta: { role: "assistant", content: draft }, finish_reason: null }],
    }),
    data({
      ...meta,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    }),
    "data: [DONE]\n\n",
  ].join("");
}
