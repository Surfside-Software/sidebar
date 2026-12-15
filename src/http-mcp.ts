import metadata from "../package.json" with { type: "json" };
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { modern } from "./modern-mcp.ts";
import { Operation } from "./agents.ts";
import { invoke, type Run } from "./operations.ts";
import { definitions, instructions } from "./tools.ts";

/** Stateless Streamable HTTP. Each request binds its own verified grant, even behind a gateway. */
export async function httpMcp(request: Request, run: Run, route: Parameters<typeof modern>[2]) {
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const connected = await run(Operation.cases.Connect.make({}));

  if (!connected.ok) return connected;

  const version = request.headers.get("mcp-protocol-version");
  const method = request.headers.get("mcp-method");

  if (
    version?.startsWith("2026-") ||
    method?.startsWith("events/") ||
    method === "server/discover"
  ) {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
      return new Response(null, { status: 415 });

    return modern(request, run, route);
  }

  const server = new Server(
    { name: "sidebar", version: metadata.version },
    {
      capabilities: { tools: {} },
      instructions,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: definitions.map(({ tool }) => tool),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
    const outcome = await invoke(run, params.name, params.arguments);

    if (!outcome.ok) return fail(outcome.error);

    return {
      content: [{ type: "text" as const, text: JSON.stringify(outcome.result) }],
      structuredContent: outcome.result,
    };
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);

  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
