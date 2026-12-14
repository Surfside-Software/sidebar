import { execFile } from "node:child_process";
import { NodeServices } from "@effect/platform-node";
import { Context, Effect, Layer, Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { AgentResult } from "../../src/agents.ts";

/** Exercise discovery, profile detection and tool calls over actual stdio pipes. */
export const connect = Effect.fnUntraced(function* (name: string, profile?: string) {
  const layer = McpClient.layerStdio({
    name,
    version: "1.0.0",
    protocol: name === "claude-code" ? McpProtocol.v2025_06_18 : McpProtocol.v2025_11_25,
    command: ChildProcess.make(process.execPath, [
      "scripts/mcp.ts",
      "--test-workspace",
      ...(profile ? ["--pilot", profile] : []),
    ]),
  }).pipe(Layer.provide(NodeServices.layer));

  const client = Context.get(yield* Layer.build(layer), McpClient.McpClient);
  const tools = yield* client.listTools();

  return Effect.fnUntraced(function* (
    action: string,
    args: Record<string, string | { title: string; excerpt: string }> = {},
  ) {
    const tool = tools.find((item) => item.name === "sidebar_" + action);

    if (!tool) return yield* Effect.die("Tool missing from discovery");

    const result = yield* client.callTool({ tool, arguments: args });

    if (result.isError) {
      const [error] = result.content;

      return {
        error: error?.type === "text" ? error.text : "Unknown error",
        threads: [],
        agents: [],
      };
    }

    const data = yield* Schema.decodeUnknownEffect(AgentResult)(result.structuredContent);

    return { ...data, error: null };
  });
});

/** Run the exact hook with synthetic host input and capture only its normal output. */
export function promptNotice(client: "Codex" | "Claude Code", profile?: string) {
  return Effect.promise(
    () =>
      new Promise<string>((resolve, reject) => {
        const hook = execFile(
          process.execPath,
          [
            "scripts/notice.ts",
            client,
            "--test-workspace",
            ...(profile ? ["--pilot", profile] : []),
          ],
          { timeout: 3000, env: { ...process.env, FORCE_COLOR: undefined } },
          (error, output, stderr) => {
            if (error || stderr) reject(new Error("Prompt hook failed"));
            else resolve(output);
          },
        );

        hook.stdin?.end(
          JSON.stringify({
            hook_event_name: "UserPromptSubmit",
            prompt: "Private prompt marker",
            session_id: "Private session marker",
          }),
        );
      }),
  );
}
