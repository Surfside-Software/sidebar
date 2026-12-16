import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { Miniflare } from "miniflare";

const headers = [
  "a2a-version",
  "accept",
  "authorization",
  "content-type",
  "cookie",
  "if-none-match",
  "mcp-method",
  "mcp-name",
  "mcp-protocol-version",
  "mcp-session-id",
  "origin",
  "user-agent",
  "sec-fetch-site",
  "sec-fetch-dest",
  "sec-fetch-user",
];

/** Preserve the configured public origin behind TLS termination. Expose no emulator endpoints. */
export async function gateway(
  local: Miniflare,
  origin: string,
  port: number,
  bind: string,
  ready: () => Promise<void>,
) {
  const host = new URL(origin).host;

  async function serve(input: IncomingMessage, output: ServerResponse) {
    const path = input.url;

    if (path === "/healthz" && input.method === "GET") {
      await ready();

      return output.writeHead(204, { "cache-control": "no-store" }).end();
    }

    if (!path?.startsWith("/") || input.headers.host !== host) return output.writeHead(400).end();
    const url = new URL(origin + path);

    if (url.pathname.startsWith("/cdn-cgi/")) return output.writeHead(404).end();

    const forwarded: [string, string][] = [];

    for (const key of headers) {
      const value = input.headers[key];

      if (value) forwarded.push([key, String(value)]);
    }

    // Undici uses cors for server-side fetch. Preserve actual browser navigation
    // metadata through Miniflare so OAuth returns a redirect to the login form.
    if (input.headers["sec-fetch-mode"] === "navigate")
      forwarded.push(["MF-Sec-Fetch-Mode", "navigate"]);

    const chunks: Buffer[] = [];
    let size = 0;

    for await (const bytes of input) {
      size += bytes.length;

      if (size > 131072) return output.writeHead(413).end();
      chunks.push(bytes);
    }

    const response = await local.dispatchFetch(url.href, {
      headers: forwarded,
      redirect: "manual",
      method: input.method ?? "GET",
      body: size ? Buffer.concat(chunks) : null,
    });

    for (const [name, value] of response.headers) {
      if (
        ![
          "set-cookie",
          "transfer-encoding",
          "content-encoding",
          "content-length",
          "connection",
        ].includes(name)
      )
        output.setHeader(name, value);
    }

    const cookies = response.headers.getSetCookie();

    if (cookies.length) output.setHeader("set-cookie", cookies);
    output.writeHead(response.status);

    if (!response.body) return output.end();
    const reader = response.body.getReader();
    output.on("close", () => {
      void reader.cancel().catch(() => undefined);
    });

    while (!output.destroyed) {
      const next = await reader.read();

      if (next.done) break;

      if (!output.write(next.value)) {
        const controller = new AbortController();
        const close = () => controller.abort();
        output.once("close", close);
        await once(output, "drain", { signal: controller.signal }).finally(() =>
          output.off("close", close),
        );
      }
    }

    return output.end();
  }

  const server = createServer((input, output) => {
    void serve(input, output).catch(() => {
      if (!output.headersSent) output.writeHead(503);
      output.end();
    });
  });

  server.listen(port, bind);
  await once(server, "listening");

  return server;
}
