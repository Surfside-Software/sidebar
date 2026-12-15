import { createServer } from "node:http";
import { Schema } from "effect";
import { once } from "node:events";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed } from "@modelcontextprotocol/sdk/shared/auth.js";
import { saveGrant } from "./grant.ts";

/** Pair only with the requested installation. Never follow discovery or token redirects across origins. */
export async function connect(base: string, file: string, show: (url: string) => void) {
  const resource = base + "/mcp";
  const state = crypto.randomUUID();
  const callback = Promise.withResolvers<string>();
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const timer = setTimeout(() => callback.reject(new Error("Sign-in timed out")), 300000);

  try {
    const address = Schema.decodeUnknownSync(
      Schema.Struct({ address: Schema.String, port: Schema.Int }),
    )(server.address());

    const local = "http://127.0.0.1:" + address.port;
    const redirectUrl = local + "/callback";
    let info: OAuthClientInformationMixed | undefined;
    let verifier = "";

    const provider: OAuthClientProvider = {
      redirectUrl,
      clientMetadata: {
        client_name: "Sidebar live adapter",
        redirect_uris: [redirectUrl],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      state: () => state,
      clientInformation: () => info,
      saveClientInformation: (value) => {
        info = value;
      },
      tokens: () => undefined,
      saveTokens: async (tokens) => {
        if (!info || !tokens.refresh_token || !tokens.expires_in)
          throw new Error("Incomplete grant");
        await saveGrant(
          file,
          info.client_id,
          {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_in: tokens.expires_in,
          },
          base,
          "new",
        );
      },
      redirectToAuthorization: (url) => {
        if (url.origin !== base) throw new Error("Unexpected issuer");
        server.on("request", (req, res) => {
          res.setHeader("cache-control", "no-store");
          res.setHeader("referrer-policy", "origin");

          if (req.headers.host !== address.address + ":" + address.port || req.method !== "GET")
            return res.writeHead(400).end();
          const incoming = new URL(req.url ?? "/", local);

          if (incoming.pathname === "/") return res.writeHead(302, { location: url.href }).end();
          const code = incoming.searchParams.get("code");

          if (
            incoming.pathname !== "/callback" ||
            incoming.searchParams.get("state") !== state ||
            incoming.searchParams.get("iss") !== base + "/api/auth"
          )
            return res.writeHead(400).end();

          if (!code) {
            callback.reject(new Error("Sign-in declined"));

            return res.writeHead(403).end("Access declined.");
          }

          callback.resolve(code);

          return res.writeHead(303, { location: base + "/pilot" }).end();
        });
        show(local);
      },
      codeVerifier: () => verifier,
      saveCodeVerifier: (value) => {
        verifier = value;
      },
    };

    const options = {
      serverUrl: resource,
      scope: "sidebar offline_access",
      fetchFn: async (url: string | URL, init?: RequestInit) => {
        if (new URL(url).origin !== base) throw new Error("Unexpected issuer");

        return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) });
      },
    };

    await auth(provider, options);
    const authorizationCode = await callback.promise;
    await auth(provider, { ...options, authorizationCode });
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
