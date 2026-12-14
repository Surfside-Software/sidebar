import { getOAuthProviderApi, oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { Schema } from "effect";

// These synthetic addresses are the entire invitation list for the loopback pilot.
export const PilotEmail = Schema.Literals([
  "avery@sidebar.test",
  "sam@sidebar.test",
  "maya@sidebar.test",
]);

export const scopes = ["sidebar", "offline_access"];

/** Used by the local migration runner and Worker with the same D1 schema. */
export function authOptions(
  database: NonNullable<BetterAuthOptions["database"]>,
  origin: string,
  secret: string,
  deliver: (email: string, code: string) => Promise<void>,
) {
  const provider = oauthProvider({
    loginPage: "/connect",
    consentPage: "/consent",
    disableJwtPlugin: true,
    resources: [origin + "/mcp"],
    clientRegistrationDefaultResources: [origin + "/mcp"],
    clientRegistrationDefaultScopes: scopes,
    allowInsecureRedirectUri: (url) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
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
    plugins: [
      emailOTP({
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "sign-in" && Schema.is(PilotEmail)(email)) await deliver(email, otp);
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

              if (!user?.emailVerified || !Schema.is(PilotEmail)(user.email)) return null;

              return { owner: user.email.split("@")[0] ?? "", clientId: token.client_id };
            },
          ),
        },
      },
    ],
  } satisfies BetterAuthOptions;
}

/** Development-only provider. The mail binding writes synthetic codes to a private local directory. */
export function pilotAuth(database: D1Database, origin: string, secret: string, mailbox: Fetcher) {
  return betterAuth(
    authOptions(database, origin, secret, async (email, code) => {
      const sent = await mailbox.fetch("https://mail.invalid/" + email.split("@")[0], {
        method: "POST",
        body: code,
      });

      if (!sent.ok) throw new Error("Local mailbox unavailable");
    }),
  );
}
