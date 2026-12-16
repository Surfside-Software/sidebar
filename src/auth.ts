import { getOAuthProviderApi, oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { Schema } from "effect";
import { Email } from "./directory.ts";
import type { Installation } from "./installation.ts";

const Registration = Schema.Struct({
  redirect_uris: Schema.Array(Schema.String),
  post_logout_redirect_uris: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const loopback = (url: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);

const samePortless = (registered: string, uri: string) => {
  const a = URL.parse(registered);
  const b = URL.parse(uri);

  return (
    !!a &&
    !!b &&
    a.protocol === "http:" &&
    loopback(a) &&
    a.hostname === b.hostname &&
    a.protocol === b.protocol &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
};

export const scopes = ["sidebar", "offline_access"];

/** Used by the local migration runner and Worker with the same D1 schema. */
export function authOptions(
  database: NonNullable<BetterAuthOptions["database"]>,
  origin: string,
  secret: string,
  deliver: (email: string, code: string) => Promise<void>,
  redirectHosts: ReadonlySet<string> = new Set(),
) {
  const allowed = (uri: string) => {
    const url = URL.parse(uri);

    return (
      !!url &&
      (url.protocol === "http:"
        ? loopback(url)
        : url.protocol === "https:" && redirectHosts.has(url.hostname))
    );
  };

  const provider = oauthProvider({
    loginPage: "/connect",
    consentPage: "/consent",
    disableJwtPlugin: true,
    resources: [origin + "/mcp"],
    clientRegistrationDefaultResources: [origin + "/mcp"],
    clientRegistrationDefaultScopes: scopes,
    allowInsecureRedirectUri: loopback,
    // Exact match, except a loopback redirect may change its port (RFC 8252 section 7.3).
    validateRedirectUri: (uri, registered) =>
      allowed(uri) && registered.some((entry) => entry === uri || samePortless(entry, uri)),
    grantTypes: ["authorization_code", "refresh_token"],
    scopes,
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
  });

  return {
    appName: "Sidebar",
    baseURL: origin,
    secret,
    database,
    logger: { disabled: true },
    telemetry: { enabled: false },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/oauth2/register") return;
        const body: unknown = ctx.body;

        if (
          !Schema.is(Registration)(body) ||
          !body.redirect_uris.every(allowed) ||
          body.post_logout_redirect_uris?.some((uri) => !allowed(uri))
        )
          return Response.json({ error: "invalid_redirect_uri" }, { status: 400 });
      }),
    },
    plugins: [
      emailOTP({
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "sign-in" && Schema.is(Email)(email)) await deliver(email, otp);
        },
      }),
      provider,
      {
        id: "sidebar-resource",
        endpoints: {
          // This endpoint has no public route. Only the resource server invokes it.
          verifySidebar: createAuthEndpoint(
            "/internal/verify",
            { method: "GET", requireHeaders: true },
            async (ctx) => {
              const header = ctx.headers.get("authorization");

              if (!header?.startsWith("Bearer ")) return null;

              const token = await getOAuthProviderApi(
                ctx,
                provider.options,
              ).requireActiveAccessToken(header.slice(7));

              if (
                !Schema.is(Schema.String)(token.sub) ||
                !Schema.is(Schema.String)(token.client_id) ||
                token.cnf ||
                token.iss !== origin + "/api/auth" ||
                ![token.aud].flat().includes(origin + "/mcp") ||
                !Schema.is(Schema.String)(token.scope) ||
                !token.scope.split(" ").includes("sidebar")
              )
                return null;
              const user = await ctx.context.internalAdapter.findUserById(token.sub);

              if (!user?.emailVerified || !Schema.is(Email)(user.email)) return null;

              return { subject: token.sub, email: user.email, clientId: token.client_id };
            },
          ),
        },
      },
    ],
  } satisfies BetterAuthOptions;
}

/** The same OAuth issuer and verified identities serve MCP and the inspector. */
export function pilotAuth(
  database: D1Database,
  config: Installation,
  deliver: (email: string, code: string) => Promise<void>,
) {
  return betterAuth(
    authOptions(database, config.origin, config.secret, deliver, config.oauthRedirectHosts),
  );
}
