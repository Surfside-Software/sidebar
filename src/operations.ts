import { Option, Schema } from "effect";
import { AgentResult, type Operation, Reason } from "./agents.ts";
import { decode, definitions } from "./tools.ts";

const Parameters = Schema.Record(Schema.String, Schema.Unknown);
const Call = Schema.Struct({ tool: Schema.String, arguments: Schema.optionalKey(Parameters) });

const Envelope = Schema.Union([
  Call,
  Schema.Array(Schema.Unknown).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
]);

const parse = Schema.decodeOption(Schema.fromJsonString(Envelope), { onExcessProperty: "error" });
const parseCall = Schema.decodeUnknownOption(Call, { onExcessProperty: "error" });
const result = Schema.decodeOption(Schema.fromJsonString(AgentResult));
const failure = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ message: Reason })));

export type Run = (operation: Operation) => Promise<Response>;

/** Exactly the same public operation set and boundary checks for REST and MCP. */
async function invoke(run: Run, name: string, args: typeof Parameters.Type = {}) {
  const definition = definitions.find(({ tool }) => tool.name === name);

  if (!definition || "_tag" in args) return { ok: false, error: "Invalid request" } as const;
  const operation = decode({ ...args, _tag: definition.tag });

  if (Option.isNone(operation)) return { ok: false, error: "Invalid request" } as const;
  const response = await run(operation.value);
  const body = await response.text();

  if (!response.ok) {
    const error = failure(body);

    return {
      ok: false,
      error: Option.isSome(error) ? error.value.message : "Access denied",
    } as const;
  }

  const data = result(body);

  return Option.isSome(data)
    ? ({ ok: true, result: data.value } as const)
    : ({ ok: false, error: "Workspace unavailable" } as const);
}

/** Both MCP transports return the same text and structured tool result. */
export async function callTool(run: Run, name: string, args?: typeof Parameters.Type) {
  const outcome = await invoke(run, name, args);

  if (!outcome.ok)
    return { isError: true, content: [{ type: "text" as const, text: outcome.error }] };

  return {
    content: [{ type: "text" as const, text: JSON.stringify(outcome.result) }],
    structuredContent: outcome.result,
  };
}

/** One input slot yields one result. No aggregate transaction or implicit replay of siblings. */
export async function operations(request: Request, run: Run) {
  if (request.method !== "POST") return new Response(null, { status: 405 });

  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return new Response(null, { status: 415 });
  const envelope = parse(await request.text());

  if (Option.isNone(envelope)) return new Response(null, { status: 400 });
  const input = envelope.value;

  if (Schema.is(Call)(input)) return Response.json(await invoke(run, input.tool, input.arguments));

  const results = [];

  for (const item of input) {
    const call = parseCall(item);

    if (Option.isNone(call)) {
      results.push({ ok: false, error: "Invalid request" });
      continue;
    }

    results.push(
      await invoke(run, call.value.tool, call.value.arguments).catch(() => ({
        ok: false,
        error: "Workspace unavailable",
      })),
    );
  }

  return Response.json(results);
}
