import metadata from "../package.json" with { type: "json" };
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Effect, Option, Redacted, Schema } from "effect";
import { AgentError, Operation, Reason } from "../src/agents.ts";
import { bearer } from "./grant.ts";

const unavailable = () => new AgentError({ message: "Local workspace unavailable" });

/** The live adapter and prompt hook use one approved identity, regardless of the hosting CLI. */
export const remote = (file: string, operation: Operation) =>
  Effect.tryPromise({
    try: async (signal) => {
      const { key, base } = await bearer(file, signal);
      const headers = { Authorization: "Bearer " + Redacted.value(key) };

      if (Operation.guards.Notices(operation)) {
        const response = await fetch(base + "/pilot/notices", {
          signal,
          method: "POST",
          headers,
          redirect: "error",
        });

        if (!response.ok) throw unavailable();

        return response.text();
      }

      const client = new Client({ name: "sidebar-live", version: metadata.version });

      const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
        requestInit: { headers, redirect: "error" },
      });

      try {
        await client.connect(transport, { signal });

        if (Operation.guards.Connect(operation)) return "{}";
        const { _tag, ...args } = operation;

        const result = await client.callTool(
          { name: "sidebar_" + _tag.toLowerCase(), arguments: args },
          undefined,
          { signal },
        );

        if (result.isError) {
          const content = result.content;

          const parsed = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ text: Reason })))(
            content,
          );

          if (Option.isSome(parsed) && parsed.value[0])
            throw new AgentError({ message: parsed.value[0].text });
          throw unavailable();
        }

        return JSON.stringify(result.structuredContent);
      } finally {
        await client.close();
      }
    },
    catch: (error) => (error instanceof AgentError ? error : unavailable()),
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.mapError((error) => (error instanceof AgentError ? error : unavailable())),
  );
