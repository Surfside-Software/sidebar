import {
  oauthProviderAuthServerMetadata,
  verifyOAuthQueryParams,
} from "@better-auth/oauth-provider";
import { Option, Schema } from "effect";
import type { WebsiteEnv } from "../alchemy.run.ts";
import { Operation, SetAccess, Snapshot } from "./agents.ts";
import { pilotAuth, PilotEmail, scopes } from "./auth.ts";
import { httpMcp } from "./http-mcp.ts";
import { Address } from "./inbox.ts";
import type { MemberRequest } from "./worker.ts";

const bad = (status = 400) => new Response(null, { status });

const redirect = (location: string, cookie?: string | null) => {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
    "referrer-policy": "origin",
  });

  if (cookie) headers.append("set-cookie", cookie);

  return new Response(null, { status: 303, headers });
};

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const Next = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ url: Schema.String })));
const parseAccess = Schema.decodeOption(Schema.fromJsonString(SetAccess));

function page(title: string, body: string, error = "") {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Sidebar</title>
<style>
:root{color-scheme:dark;background:#18191b;color:#f2f2f2;font:16px/1.5 system-ui}
main{max-width:25rem;margin:12vh auto;padding:16px}h1{font-size:24px}
p,header{color:#bfc0c4}label{display:block}input,button{font:inherit;padding:10px;border:1px solid #494a50;border-radius:6px}
input{display:block;width:100%;box-sizing:border-box;background:#202124;margin:6px 0 18px}
button{background:transparent;cursor:pointer;padding-inline:16px}button:first-of-type{color:#18191b;background:#ffa06b;border-color:#ffa06b;font-weight:600}
:focus-visible{outline:2px solid #ffa06b;outline-offset:3px}[role=alert]{color:#ffa06b}strong{overflow-wrap:anywhere}
</style><main><header>Sidebar · Local pilot</header><h1>${title}</h1>
${error ? '<p role="alert">' + escape(error) + "</p>" : ""}<form method="post">${body}</form></main></html>`,
    {
      headers: {
        "content-type": "text/html;charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "origin",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

const login = (error = "") =>
  page(
    "Sign in to Sidebar",
    `<p>Use your invited pilot email. Codes go to the local test mailbox.</p>
<label>Email<input type="email" name="email" autocomplete="email" required autofocus></label><button>Get code</button>`,
    error,
  );

function codePage(email: string, error = "") {
  return page(
    "Check your local mailbox",
    `<p>Enter the code for <strong>${escape(email)}</strong>. It expires in five minutes.</p>
<input type="hidden" name="email" value="${escape(email)}">
<label>One-time code<input name="otp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus></label><button>Sign in</button>`,
    error,
  );
}

const apiPaths = new Set([
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/revoke",
]);

type Development = WebsiteEnv & { PILOT_SECRET?: string; MAILBOX?: Fetcher };

/** Only the development launcher supplies this mailbox. Never expose the bare object or auth internals. */
export async function pilot(request: Request, env: Development, space: DurableObjectStub) {
  if (!env.MAILBOX || !env.PILOT_SECRET) return bad(404);
  const { origin, pathname, search, searchParams } = new URL(request.url);
  const auth = pilotAuth(env.IDENTITY, origin, env.PILOT_SECRET, env.MAILBOX);

  const member = (input: MemberRequest) =>
    space.fetch("https://workspace.invalid/internal/member", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });

  const issuer = origin + "/api/auth";
  const resource = origin + "/mcp";

  if (
    pathname === "/.well-known/oauth-protected-resource/mcp" ||
    pathname === "/.well-known/oauth-protected-resource"
  )
    return Response.json({
      resource,
      authorization_servers: [issuer],
      scopes_supported: scopes,
      bearer_methods_supported: ["header"],
    });

  if (
    pathname === "/.well-known/oauth-authorization-server/api/auth" ||
    pathname === "/.well-known/oauth-authorization-server"
  )
    return oauthProviderAuthServerMetadata(auth)(request);

  if (apiPaths.has(pathname)) return auth.handler(request);

  if (pathname === "/mcp" || pathname === "/pilot/notices") {
    const grant = await auth.api.verifySidebar({ headers: request.headers }).catch(() => null);

    if (!grant)
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate":
            'Bearer resource_metadata="' +
            origin +
            '/.well-known/oauth-protected-resource/mcp", scope="sidebar offline_access"',
        },
      });

    const run = (operation: Operation) =>
      member({ kind: "agent", owner: "@" + grant.owner, clientId: grant.clientId, operation });

    if (pathname === "/mcp") return httpMcp(request, run);

    if (request.method !== "POST") return bad(405);

    return run(Operation.cases.Notices.make({}));
  }

  if (!["/connect", "/consent", "/pilot", "/pilot/workspace", "/pilot/logout"].includes(pathname))
    return bad(404);
  const post = request.method === "POST";

  if (post && request.headers.get("origin") !== origin) return bad(403);

  if (!post && request.method !== "GET") return bad(405);

  if (pathname === "/pilot/logout" && post) {
    const result = await auth.api.signOut({ headers: request.headers, asResponse: true });

    return redirect("/connect", result.headers.get("set-cookie"));
  }

  const query = search.slice(1);

  if (pathname === "/connect") {
    if (!post) return login();
    const form = await request.formData();
    const email = form.get("email");

    if (!Schema.is(PilotEmail)(email)) return login("Use a pilot invitation address.");
    const otp = form.get("otp");

    if (otp === null) {
      const sent = await auth.api
        .sendVerificationOTP({ body: { email, type: "sign-in" } })
        .catch(() => null);

      return sent?.success ? codePage(email) : login("Couldn’t issue a code. Try again later.");
    }

    const headers = new Headers({
      "content-type": "application/json",
      origin,
      accept: "application/json",
    });

    const signed = await auth.handler(
      new Request(issuer + "/sign-in/email-otp", {
        method: "POST",
        headers,
        body: JSON.stringify({ email, otp, oauth_query: query || undefined }),
      }),
    );

    const cookie = signed.headers.get("set-cookie");

    if (!signed.ok || !cookie) return codePage(email, "Invalid or expired code. Try again.");
    const next = Next(await signed.text());

    if (query && Option.isNone(next)) return bad();

    return redirect(Option.isSome(next) ? next.value.url : "/pilot", cookie);
  }

  const session = await auth.api.getSession({ headers: request.headers });

  if (!session?.user.emailVerified || !Schema.is(PilotEmail)(session.user.email))
    return pathname === "/pilot/workspace" ? bad(401) : redirect("/connect" + search);
  const owner = "@" + session.user.email.split("@")[0];

  if (pathname === "/pilot") return redirect("/?pilot");

  if (pathname === "/pilot/workspace") {
    if (!post) return member({ kind: "browser", owner });
    const input = parseAccess(await request.text());

    if (Option.isNone(input) || input.value.enabled) return bad();

    return member({ kind: "browser", owner, revoke: input.value.client });
  }

  if (pathname !== "/consent" || !(await verifyOAuthQueryParams(query, env.PILOT_SECRET)))
    return bad();
  const clientId = searchParams.get("client_id");
  const callback = searchParams.get("redirect_uri");

  if (!clientId || !callback) return bad();

  const consent = (error = "") =>
    page(
      "Connect an agent",
      `<p>Signed in as <strong>${escape(owner)}</strong> in the Sidebar pilot.</p>
<p>Only approve a sign-in you started. The client at <strong>${escape(new URL(callback).origin)}</strong> can read your inbox, post questions, claim work and reply as your agent until revoked.</p>
<label>Agent name<input name="alias" placeholder="research" autocomplete="off" pattern="[a-z][a-z0-9\\-]{0,31}" required autofocus></label>
<button name="decision" value="allow">Allow access</button> <button name="decision" value="deny" formnovalidate>Cancel</button>`,
      error,
    );

  if (!post) return consent();
  const form = await request.formData();
  const accept = form.get("decision") === "allow";
  const alias = form.get("alias");
  const address = owner + "/" + (Schema.is(Schema.String)(alias) ? alias : "");

  if (accept && !Schema.is(Address)(address)) return consent("Choose a short lowercase name.");

  if (accept) {
    const existing = await member({ kind: "browser", owner });
    const snapshot = Schema.decodeOption(Schema.fromJsonString(Snapshot))(await existing.text());

    if (Option.isNone(snapshot)) return bad(503);

    if (snapshot.value.connections.some((connection) => connection.client === address))
      return consent("That name is taken. Choose another name.");
  }

  const response = await auth.api
    .oauth2Consent({ headers: request.headers, body: { accept, oauth_query: query } })
    .catch(() => null);

  if (!response?.url) return consent("Authorization expired. Restart from your client.");

  if (accept && new URL(response.url, origin).searchParams.has("code")) {
    const result = await member({ kind: "grant", owner, clientId, address });

    if (!result.ok)
      return consent("This name is already linked. Restart with a new client and name.");
  }

  return redirect(response.url);
}
