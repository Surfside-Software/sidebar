import { Effect, Option, Redacted, Schema } from "effect";
import { AgentError, AgentResult, Operation, Reason } from "../../src/agents.ts";
import { bearer } from "../../scripts/grant.ts";
import { decode, definitions } from "../../src/tools.ts";
import { invalid, unavailable } from "./failure.ts";
import type { Selection } from "./profiles.ts";

const failed = () => new AgentError({ message: "Local workspace unavailable" });

const Result = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), result: AgentResult }),
  Schema.Struct({ ok: Schema.Literal(false), error: Reason }),
]);

const parse = Schema.decodeOption(Schema.fromJsonString(Result));

/** Use the same operation and receipt semantics as remote MCP, in a single HTTP exchange. */
export const request = (profile: Selection, operation: Operation) =>
  Effect.tryPromise({
    try: async (signal) => {
      const { key, base } = await bearer(profile.file, signal);
      const { _tag, ...args } = operation;

      const response = await fetch(base + "/api/v1/operations", {
        signal,
        method: "POST",
        redirect: "error",
        headers: {
          authorization: "Bearer " + Redacted.value(key),
          "content-type": "application/json",
        },
        body: JSON.stringify({ tool: "sidebar_" + _tag.toLowerCase(), arguments: args }),
      });

      if (response.status === 401 || response.status === 403)
        throw new AgentError({ message: "Access denied" });

      if (!response.ok) throw failed();

      const result = parse(await response.text());

      if (Option.isNone(result)) throw failed();

      if (!result.value.ok) throw new AgentError({ message: result.value.error });

      return result.value.result;
    },
    catch: (error) => (error instanceof AgentError ? error : failed()),
  }).pipe(
    Effect.timeout("8 seconds"),
    Effect.mapError((error) => (error instanceof AgentError ? error : failed())),
  );

const args = Schema.decodeOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)));

/** Accept private input from stdin, keeping bodies and claim handles out of shell history. */
export const call = (profile: Selection, tool: string) =>
  Effect.gen(function* () {
    const entry = definitions.find((definition) => definition.tool.name === tool);

    if (!entry || process.stdin.isTTY)
      return yield* invalid("Pass one tool name and pipe its JSON arguments on stdin.");

    const input = yield* Effect.tryPromise({
      try: async () => {
        const bytes = new Uint8Array(131072);
        let size = 0;

        for await (const chunk of Bun.stdin.stream()) {
          if (size + chunk.length > bytes.length) return Option.none();
          bytes.set(chunk, size);
          size += chunk.length;
        }

        return args(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
      },
      catch: () => invalid("Cannot read tool arguments."),
    });

    if (Option.isNone(input) || "_tag" in input.value)
      return yield* invalid("Invalid tool arguments.");
    const operation = decode({ ...input.value, _tag: entry.tag });

    if (Option.isNone(operation)) return yield* invalid("Invalid tool arguments.");

    return yield* request(profile, operation.value).pipe(
      Effect.mapError((error) => unavailable(error.message)),
    );
  });
