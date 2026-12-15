import metadata from "../package.json" with { type: "json" };
import { Cause, Effect, Layer, Logger, Option, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { AgentError, AgentResult, Operation } from "../src/agents.ts";
import { definitions, decode, instructions } from "../src/tools.ts";

type Dispatch = (name: string, operation: Operation) => Effect.Effect<string, AgentError>;

const parseResult = Schema.decodeEffect(Schema.fromJsonString(AgentResult));

/** Share tool discovery, validation and dispatch across Node development and the compiled client. */
export function stdio(dispatch: Dispatch, demo: boolean) {
  const run = Effect.fnUntraced(function* (operation: Operation) {
    const { clientInfo } = yield* McpSchema.McpRequestContext;
    const name = clientInfo?.name ?? "";

    const text = yield* dispatch(name, operation);

    return yield* parseResult(text).pipe(
      Effect.mapError(() => new AgentError({ message: "Local workspace unavailable" })),
    );
  });

  const failure = (error: AgentError) =>
    new McpSchema.CallToolResult({
      isError: true,
      content: [{ type: "text", text: error.message }],
    });

  const registrations = McpServer.toolSource({
    list: (!demo ? Effect.void : run(Operation.cases.Connect.make({}))).pipe(
      Effect.ignore,
      Effect.as(definitions.map(({ tool }) => new McpSchema.Tool(tool))),
    ),
    call: (name, args) =>
      Effect.gen(function* () {
        const definition = definitions.find(({ tool }) => tool.name === name);

        if (!definition) return yield* new Cause.NoSuchElementError();

        if (args && "_tag" in args) return failure(new AgentError({ message: "Invalid request" }));
        const operation = decode({ ...args, _tag: definition.tag });

        if (Option.isNone(operation))
          return failure(new AgentError({ message: "Invalid request" }));

        return yield* run(operation.value).pipe(
          Effect.match({
            onFailure: failure,
            onSuccess: (data) =>
              new McpSchema.CallToolResult({
                structuredContent: data,
                content: [{ type: "text", text: JSON.stringify(data) }],
              }),
          }),
        );
      }),
  });

  return McpServer.layerStdio({
    name: "sidebar",
    version: metadata.version,
    registrations,
    instructions,
    protocols: [
      McpProtocol.v2026_07_28,
      McpProtocol.v2025_11_25,
      McpProtocol.v2025_06_18,
      McpProtocol.v2025_03_26,
      McpProtocol.v2024_11_05,
    ],
  }).pipe(Layer.provide(Logger.layer([])));
}
