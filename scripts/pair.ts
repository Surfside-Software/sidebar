import { createServer } from "node:http";
import { Schema } from "effect";
import { once } from "node:events";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed } from "@modelcontextprotocol/sdk/shared/auth.js";
import { defaultOrigin, Origin, profileFile, saveGrant } from "./grant.ts";

async function link() {
  const index = process.argv.indexOf("--origin");
  const base = index === -1 ? defaultOrigin : process.argv[index + 1];

  if (!Schema.is(Origin)(base)) {
    console.error("Use an HTTPS origin or a loopback address without a path.");
    process.exitCode = 1;

    return;
  }

  const resource = base + "/mcp";
  console.log("Requesting a Sidebar connection to", base);
  const file = profileFile(process.argv[2]);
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
        console.log("Open this local address to connect Sidebar", local);
      },
      codeVerifier: () => verifier,
      saveCodeVerifier: (value) => {
        verifier = value;
      },
    };

    const options = { serverUrl: resource, scope: "sidebar offline_access" };
    await auth(provider, options);
    const authorizationCode = await callback.promise;
    await auth(provider, { ...options, authorizationCode });
    console.log("Sidebar connected.");
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

await link().catch(() => {
  console.error("Could not connect Sidebar. Check the server and restart sign-in.");
  process.exitCode = 1;
});
