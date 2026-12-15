import { request } from "node:http";
import { textOnly } from "./completion.ts";
import { failed, refused } from "./draft.ts";
import type { Host } from "./policy.ts";

/** Reconstruct the authorized turn. Never proxy the harness's own instructions, tools, metadata or headers. */
function restricted(host: Host, prompt: string) {
  const { adapter, model } = host;
  const stream = adapter !== "local";

  if (adapter === "codex-acp" || adapter === "t3") {
    return {
      path: "/v1/responses",
      body: {
        input: prompt,
        model,
        stream,
        store: false,
        max_output_tokens: 2048,
      },
    };
  }

  return {
    path: adapter === "claude-agent-acp" ? "/v1/messages" : "/v1/chat/completions",
    body: { messages: [{ role: "user", content: prompt }], model, stream, max_tokens: 2048 },
  };
}

/** One bounded, credential-free POST per authorized run. No redirects, proxy, tools or provider defaults. */
export function inference(host: Host, signal: AbortSignal) {
  let used = false;

  return async (prompt: string) => {
    signal.throwIfAborted();

    if (used) throw refused();
    used = true;
    const { path, body } = restricted(host, prompt);
    const data = JSON.stringify(body);

    if (data.length > 160000) throw refused();

    return new Promise<string>((resolve, reject) => {
      const req = request(
        {
          agent: false,
          host: "127.0.0.1",
          port: host.port,
          path,
          method: "POST",
          signal,
          headers: {
            "content-type": "application/json",
            "content-length": new TextEncoder().encode(data).length,
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.destroy();
            reject(failed());

            return;
          }

          let value = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            value += chunk;

            if (value.length > 262144) {
              res.destroy();
              reject(refused());
            }
          });
          res.on("end", () => {
            try {
              resolve(textOnly(host, value));
            } catch {
              reject(refused());
            }
          });
          res.on("error", () => reject(failed()));
          res.on("aborted", () => reject(failed()));
        },
      );

      req.on("error", () => reject(failed()));
      req.end(data);
    });
  };
}
