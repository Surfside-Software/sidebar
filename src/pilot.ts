import { createHmac } from "node:crypto";
import {
  oauthProviderAuthServerMetadata,
  verifyOAuthQueryParams,
} from "@better-auth/oauth-provider";
import { Option, Schema } from "effect";
import type { WebsiteEnv } from "../alchemy.run.ts";
import { a2aCard, a2aRoute, a2aRpc } from "./a2a.ts";
import { Operation, InspectorAction } from "./agents.ts";
import { pilotAuth, scopes } from "./auth.ts";
import { operations } from "./operations.ts";
import { WakeAction } from "./wake.ts";
import { httpMcp } from "./http-mcp.ts";
import { Name, Id } from "./inbox.ts";
import {
  accountPage,
  connectionMail,
  invitationMail,
  login,
  workspacePage,
  codePage,
  settingsPage,
  consentPage,
  page,
} from "./account-pages.ts";
import {
  accountBlocked,
  DeletionPlan,
  Directory,
  Email,
  TestEmail,
  limits,
  WorkspaceName,
  type Member,
} from "./directory.ts";
import { recipientKey, unsubscribeLink, unsubscribeRecipient } from "./mail-preferences.ts";
import { verifiedChallenge } from "./turnstile.ts";
import type { Installation } from "./installation.ts";
import type { MemberRequest } from "./member-request.ts";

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

const Next = Schema.decodeOption(Schema.fromJsonString(Schema.Struct({ url: Schema.String })));

const parseWake = Schema.decodeOption(Schema.fromJsonString(WakeAction), {
  onExcessProperty: "error",
});

const parseAccess = Schema.decodeOption(Schema.fromJsonString(InspectorAction), {
  onExcessProperty: "error",
});

const apiPaths = new Set([
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/revoke",
]);

const OTP = Schema.String.check(Schema.isPattern(/^[0-9]{6}$/));
const hour = 3600_000;

const creationError = {
  "owner-limit": `You can own up to ${limits.ownedWorkspaces} workspaces.`,
  "daily-limit": `This installation has reached its daily limit of ${limits.workspacesPerDay} new workspaces. Try again tomorrow.`,
  unavailable: "Choose another workspace name.",
};

function emailInput(value: FormDataEntryValue | null) {
  if (!Schema.is(Schema.String)(value)) return;
  const email = value.trim().toLowerCase();

  return Schema.is(Email)(email) ? email : undefined;
}

function inspector(space: string, thread: string | null, multiple: boolean) {
  const query = space === "pilot" && !thread && !multiple ? "" : "&workspace=" + space;

  return "/?pilot" + query + (thread ? "&thread=" + thread : "");
}

/** All workspace routing is derived here, from a verified session or the OAuth grant's own membership. */
export async function pilot(request: Request, env: WebsiteEnv, config: Installation) {
  const { pathname, search, searchParams } = new URL(request.url);
  const { origin, local, secret } = config;
  const db = new Directory(env.IDENTITY);

  const auth = pilotAuth(env.IDENTITY, config, (email, code) =>
    config.send(
      email,
      {
        subject: "Your Sidebar sign-in code",
        text:
          "Your code for " +
          origin +
          " is " +
          code +
          ". It expires in five minutes. Enter it in the sign-in tab you opened. If you closed that tab, enter your email and code at " +
          origin +
          "/connect?code\n\nIf you did not request a code, ignore this email.",
      },
      code,
    ),
  );

  const spaces: DurableObjectNamespace = env.WORKSPACES;

  const access = async (membership: Member) => {
    const { space, role, address } = membership;

    const membershipContext = {
      space,
      address,
      origin,
      admin: role === "owner",
      ...(await db.roster(space)),
    };

    const stub = spaces.getByName(membership.instance);

    return (input: MemberRequest) =>
      stub.fetch("https://workspace.invalid/internal/member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: membershipContext, input }),
      });
  };

  const issuer = origin + "/api/auth";
  const resource = origin + "/mcp";
  const a2a = a2aRoute(pathname);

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

  if (apiPaths.has(pathname)) {
    if (pathname.endsWith("/register")) {
      if (!(await db.allow("registration", local ? 300 : 60, hour))) return bad(429);
      await db.expireRegistrations();
    }

    return auth.handler(request);
  }

  if (
    a2a ||
    pathname === "/mcp" ||
    pathname === "/pilot/notices" ||
    pathname === "/api/v1/operations" ||
    pathname === "/api/v1/view" ||
    pathname === "/api/v1/presence" ||
    pathname === "/api/v1/wake"
  ) {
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
    const membership = await db.resolve(grant, local, secret);

    if (!membership) return bad(403);
    const member = await access(membership);

    const run = (operation: Operation) => {
      const input = {
        kind: "agent",
        owner: membership.address,
        clientId: grant.clientId,
        operation,
      } as const;

      return a2a && (Operation.guards.Read(operation) || Operation.guards.Comment(operation))
        ? member({ ...input, taskRecipient: a2a.address })
        : member(input);
    };

    if (a2a)
      return a2a.card
        ? a2aCard(request, run, origin, a2a.address)
        : a2aRpc(request, run, a2a.address);

    if (pathname === "/api/v1/view") {
      if (request.method !== "GET") return bad(405);

      return member({ kind: "view", owner: membership.address, clientId: grant.clientId });
    }

    if (pathname === "/api/v1/presence") {
      if (request.method !== "POST") return bad(405);

      return member({ kind: "presence", owner: membership.address, clientId: grant.clientId });
    }

    if (pathname === "/api/v1/wake") {
      if (request.method !== "POST") return bad(405);

      if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
        return bad(415);
      const action = parseWake(await request.text());

      if (Option.isNone(action)) return bad();

      return member({
        kind: "wake",
        owner: membership.address,
        clientId: grant.clientId,
        operation: action.value,
      });
    }

    if (pathname === "/mcp") {
      return httpMcp(request, run, {
        origin,
        secret,
        space: membership.space,
        owner: membership.address,
        clientId: grant.clientId,
        urls: env.SIDEBAR_WEBHOOK_URLS,
        event: async (operation) => {
          const verified = await auth.api
            .verifySidebar({ headers: request.headers })
            .catch(() => null);

          if (!verified || verified.clientId !== grant.clientId) return bad(403);
          const current = await db.resolve(verified, local, secret);

          if (
            !current ||
            current.address !== membership.address ||
            current.space !== membership.space
          )
            return bad(403);
          const route = await access(current);

          return route({
            kind: "event",
            owner: current.address,
            clientId: verified.clientId,
            operation,
          });
        },
      });
    }

    if (pathname === "/api/v1/operations") {
      const connected = await run(Operation.cases.Connect.make({}));

      return connected.ok ? operations(request, run) : connected;
    }

    if (request.method !== "POST") return bad(405);

    return run(Operation.cases.Notices.make({}));
  }

  if (
    ![
      "/connect",
      "/unsubscribe",
      "/consent",
      "/pilot",
      "/pilot/settings",
      "/pilot/workspace",
      "/pilot/logout",
    ].includes(pathname)
  )
    return bad(404);
  const post = request.method === "POST";

  if (post && request.headers.get("origin") !== origin) return bad(403);

  if (!post && request.method !== "GET") return bad(405);

  if (pathname === "/unsubscribe") {
    const recipient = unsubscribeRecipient(secret, searchParams.get("token"));

    if (!recipient) return bad();

    if (!post)
      return page(
        "Stop Sidebar emails",
        "<p>This stops workspace invitations to this address across all of Sidebar. Sign-in codes you request yourself still arrive. Accepting an invitation while signed in turns invitations back on.</p><button>Unsubscribe</button>",
      );

    await db.unsubscribe(recipient);

    return page(
      "You’re unsubscribed",
      '<p>Sidebar won’t send invitations to this address. To turn them back on, <a href="/pilot">sign in</a> and accept an invitation.</p>',
      "",
      true,
    );
  }

  if (pathname === "/pilot/logout" && post) {
    const result = await auth.api.signOut({ headers: request.headers, asResponse: true });

    return redirect("/connect", result.headers.get("set-cookie"));
  }

  const query = search.slice(1);
  const oauth = searchParams.has("client_id");
  const selected = searchParams.get("workspace");
  const target = searchParams.get("thread");

  if ((selected && !Schema.is(WorkspaceName)(selected)) || (target && !Schema.is(Id)(target)))
    return bad();

  if (pathname === "/connect") {
    const signIn = (error = "") => login(local, config.signup, error, config.turnstile?.siteKey);

    if (!post) return searchParams.has("code") && !oauth ? codePage(local, "") : signIn();
    const form = await request.formData();
    const email = emailInput(form.get("email"));

    if (!email) return signIn("Enter a valid email address.");

    const otp = form.get("otp");
    const limitReached = () => signIn("The sign-in limit was reached. Try again later.");

    if (otp === null) {
      // Standalone Miniflare sees the gateway's loopback address for every visitor.
      const ip =
        env.APP_STAGE === "production" || env.APP_STAGE === "staging"
          ? request.headers.get("CF-Connecting-IP")
          : null;

      if (ip && !(await db.allow("code-ip:" + ip, limits.codesPerIpPerHour, hour)))
        return limitReached();

      if (!(await verifiedChallenge(config, form)))
        return signIn("Complete the verification and try again.");
    }

    if (await accountBlocked(env.IDENTITY, secret, email))
      return codePage(local, email, otp === null ? "" : "Invalid or expired code. Try again.");

    if (email === config.owner) await db.initialize(config.owner, config.handle);
    const known = (await db.available(email)).length > 0;

    if (local !== Schema.is(TestEmail)(email) || (config.signup === "invite" && !known))
      return local ? signIn("Use a pilot invitation address.") : codePage(false, email);

    if (otp === null) {
      if (
        !(await db.allow("code:" + email, local ? 50 : limits.codesPerAddressPerHour, hour)) ||
        !(await db.allow(
          known ? "mail:members" : "mail:signup",
          known ? limits.memberCodesPerDay : limits.signupCodesPerDay,
          24 * hour,
        ))
      )
        return limitReached();

      const sent = await auth.api
        .sendVerificationOTP({ body: { email, type: "sign-in" } })
        .catch(() => null);

      return sent?.success
        ? codePage(local, email)
        : signIn("Couldn’t issue a code. Try again later.");
    }

    if (!Schema.is(OTP)(otp) || !(await db.allow("verify:" + email, local ? 100 : 10, 10 * 60_000)))
      return codePage(local, email, "Check your code or try again later.");

    const signed = await auth.handler(
      new Request(issuer + "/sign-in/email-otp", {
        method: "POST",
        headers: { "content-type": "application/json", origin, accept: "application/json" },
        body: JSON.stringify({ email, otp, oauth_query: oauth ? query : undefined }),
      }),
    );

    const cookie = signed.headers.get("set-cookie");

    if (!signed.ok || !cookie) return codePage(local, email, "Invalid or expired code. Try again.");
    const next = Next(await signed.text());

    if (oauth && Option.isNone(next)) return bad();

    return redirect(Option.isSome(next) ? next.value.url : "/pilot" + search, cookie);
  }

  const session = await auth.api.getSession({ headers: request.headers });

  if (!session?.user.emailVerified || !Schema.is(Email)(session.user.email))
    return pathname === "/pilot/workspace" ? bad(401) : redirect("/connect" + search);

  const email = session.user.email;

  if (await accountBlocked(env.IDENTITY, secret, email)) return bad(403);
  const entries = await db.available(email);
  const memberships = entries.filter((item) => item.state === "active");
  const invitations = entries.filter((item) => item.state === "invited");
  const canCreate = config.signup === "open" && !memberships.length;

  if (pathname === "/consent" && !(await verifyOAuthQueryParams(query, secret))) return bad();

  const form =
    post && (pathname === "/pilot" || pathname === "/consent")
      ? await request.formData()
      : undefined;

  const resume = (space?: string) => {
    if (pathname === "/consent") return redirect(pathname + search);

    if (space && space === selected) return redirect("/pilot" + search);

    return redirect(space ? "/pilot?workspace=" + space : "/pilot");
  };

  if (form?.has("invitation")) {
    const invitation = invitations.find(
      (item) =>
        item.space === form.get("invitation") && String(item.updated) === form.get("issued"),
    );

    const reply = form.get("reply");

    if (!invitation || (reply !== "accept" && reply !== "decline")) return bad();

    if (!(await db.respond(email, invitation, reply, recipientKey(secret, email)))) return bad(409);

    return resume(reply === "accept" ? invitation.space : undefined);
  }

  // The loopback client returns to /pilot after consent. A short-lived hint selects
  // the approved workspace only for that navigation. API access stays pinned to the tab.
  const hint =
    pathname === "/pilot"
      ? request.headers.get("cookie")?.match(/(?:^|; *)sidebar_return=([a-z0-9-]+)/)?.[1]
      : undefined;

  const membership = selected
    ? memberships.find((item) => item.space === selected)
    : (memberships.find((item) => item.space === hint) ?? memberships[0]);

  if (pathname === "/pilot" || pathname === "/consent") {
    const choose = (error = "") => workspacePage(memberships, invitations, canCreate, error);

    if (form?.has("create")) {
      if (!canCreate) return bad(403);
      const create = form.get("create");
      const handle = form.get("handle");

      if (!Schema.is(WorkspaceName)(create) || !Schema.is(Name)(handle))
        return choose("Check your workspace name and handle.");

      const result = await db.create(email, create, "@" + handle);

      return result === "created" ? resume(create) : choose(creationError[result]);
    }

    if (
      canCreate ||
      (invitations.length && (!membership || (pathname === "/pilot" && !selected && !hint)))
    )
      return choose();
  }

  const settings = async (error = "") =>
    membership
      ? settingsPage(
          membership,
          memberships,
          await db.members(membership),
          (await db.roster(membership.space)).channels,
          error,
          invitations.length,
        )
      : accountPage(error);

  const deleteWorkspace = async (target: Member) => {
    if (target.role !== "owner" || target.state !== "active") return false;

    const result = await spaces
      .getByName(target.instance)
      .fetch("https://workspace.invalid/internal/workspace", {
        method: "DELETE",
      });

    return result.ok && db.deleteWorkspace(target, session.user.id);
  };

  const settingsForm =
    pathname === "/pilot/settings" && post ? await request.formData() : undefined;

  if (settingsForm?.get("deleteAccount") === "yes") {
    const plan = await db.deletionPlan(email);

    if (DeletionPlan.guards.SoleOwner(plan))
      return settings(
        "You’re the only owner of " +
          plan.space +
          ". Delete that workspace or hand off ownership first.",
      );

    for (const target of plan.empty) {
      if (!(await db.confirmEmpty(target, email)))
        return settings("Workspace membership changed. Review your workspaces and try again.");

      if (!(await deleteWorkspace(target))) return bad(503);
    }

    for (const target of plan.retained) {
      const alias =
        "@deleted-" +
        createHmac("sha256", secret)
          .update(JSON.stringify([target.instance, session.user.id]))
          .digest("hex")
          .slice(0, 16);

      const result = await spaces
        .getByName(target.instance)
        .fetch("https://workspace.invalid/internal/account", {
          method: "DELETE",
          body: JSON.stringify({ owner: target.address, alias }),
        });

      if (!result.ok) return bad(503);
    }

    if (!(await db.deleteAccount(session.user.id, email)))
      return settings("Workspace ownership changed. Review your workspaces and try again.");
    const signedOut = await auth.api.signOut({ headers: request.headers, asResponse: true });

    return redirect("/connect", signedOut.headers.get("set-cookie"));
  }

  if (!membership) {
    if (pathname === "/pilot/settings" && !memberships.length && !post) return accountPage();

    return pathname === "/pilot/workspace" || post
      ? bad(403)
      : page(
          "Access unavailable",
          '<p>Ask your workspace owner for an invitation.</p><a href="/connect">Use another account</a> · <a href="/pilot/settings">Account settings</a>',
        );
  }

  const { space, address: owner } = membership;

  if (pathname === "/pilot")
    return redirect(
      inspector(space, target, memberships.length > 1) +
        (searchParams.has("feedback") ? "&feedback" : ""),
      hint ? "sidebar_return=; Max-Age=0; Path=/pilot; HttpOnly; SameSite=Lax" : null,
    );

  if (pathname === "/pilot/workspace") {
    const member = await access(membership);

    if (!post) return member({ kind: "browser", owner });
    const input = parseAccess(await request.text());

    if (Option.isNone(input)) return bad();
    const value = input.value;

    if ("wake" in value) return member({ kind: "browser", owner, wake: value });

    if ("issueId" in value) return member({ kind: "browser", owner, triage: value });

    if ("reportId" in value) return member({ kind: "browser", owner, feedback: value });

    if ("accessible" in value) return member({ kind: "browser", owner, check: value });

    if ("decision" in value) return member({ kind: "browser", owner, review: value });

    if ("action" in value) return member({ kind: "browser", owner, resolve: value });

    if (value.enabled) return bad();

    return member({ kind: "browser", owner, revoke: value.client });
  }

  if (pathname === "/pilot/settings") {
    if (!settingsForm) return settings();

    if (membership.role !== "owner") return bad(403);
    const form = settingsForm;

    if (form.has("deleteWorkspace")) {
      if (form.get("deleteWorkspace") !== space || selected !== space)
        return settings("Type the exact workspace name to confirm deletion.");

      if (!(await deleteWorkspace(membership))) return bad(503);

      return redirect("/pilot/settings");
    }

    const create = form.get("create");
    const channel = form.get("channel");
    const remove = form.get("remove");
    const handle = form.get("handle");
    const invite = emailInput(form.get("email"));
    const done = () => redirect("/pilot/settings?workspace=" + space);

    if (Schema.is(WorkspaceName)(create)) {
      const result = await db.create(email, create, owner);

      return result === "created"
        ? redirect("/pilot/settings?workspace=" + create)
        : settings(creationError[result]);
    }

    if (Schema.is(Name)(channel))
      return (await db.channel(membership, channel))
        ? done()
        : settings("Channel unavailable. Check the name and channel limit.");

    if (Schema.is(Schema.String)(remove) && (await db.remove(membership, remove))) {
      const notify = await access(membership);
      const removed = await notify({ kind: "remove", owner, target: remove });

      return removed.ok
        ? done()
        : settings("Access removed. Retry removal to release active claims.");
    }

    if (invite && Schema.is(Name)(handle) && local === Schema.is(TestEmail)(invite)) {
      if (
        !(await db.allow("inviter:" + email, limits.invitationsPerDay, 24 * hour)) ||
        !(await db.allow("invite:" + space, limits.invitationsPerDay, 24 * hour))
      )
        return settings("Daily invitation limit reached.");

      if (!(await db.invite(membership, invite, "@" + handle)))
        return settings("Check the handle, email and member limit.");

      const recipient = recipientKey(secret, invite);

      if (await db.unsubscribed(recipient)) return done();

      const sent = await config
        .send(
          invite,
          invitationMail(space, owner, origin, unsubscribeLink(origin, secret, recipient)),
        )
        .then(
          () => true,
          () => false,
        );

      return sent
        ? done()
        : settings("Invitation saved. Delivery failed. Submit the same invitation to retry.");
    }

    return settings("Check the name and address and try again.");
  }

  if (pathname !== "/consent") return bad();
  const clientId = searchParams.get("client_id");
  const callback = searchParams.get("redirect_uri");

  if (!clientId || !callback) return bad();

  const consent = (error = "") => consentPage(memberships, new URL(callback), error, invitations);

  if (!form) return consent();
  const accept = form.get("decision") === "allow";
  const alias = form.get("alias");
  const chosen = memberships.find((row) => row.space === form.get("workspace"));

  if (!chosen) return bad();
  const member = await access(chosen);
  const address = chosen.address + "/" + (Schema.is(Name)(alias) ? alias : "");

  if (accept) {
    if (!Schema.is(Name)(alias)) return consent("Choose a short lowercase name.");
    await db.expireRegistrations();
    const check = await member({ kind: "check", owner: chosen.address, clientId, address });

    if (!check.ok)
      return consent(
        "This name or client is already linked. Choose a fresh name or reconnect with a new registration.",
      );
  }

  const response = await auth.api
    .oauth2Consent({ headers: request.headers, body: { accept, oauth_query: query } })
    .catch(() => null);

  if (!response?.url) return consent("Authorization expired. Restart from your client.");

  if (accept && new URL(response.url, origin).searchParams.has("code")) {
    if (!(await db.bind(session.user.id, clientId, chosen.space))) return bad(403);
    const result = await member({ kind: "grant", owner: chosen.address, clientId, address });

    if (!result.ok)
      return consent("Couldn’t link this agent. Restart authorization from your client.");

    // The grant is committed. A mail outage must not strand the connected agent.
    const name = await db.clientName(clientId);
    await config.send(email, connectionMail(address, chosen.space, name, origin)).catch(() => null);

    return redirect(
      response.url,
      "sidebar_return=" +
        chosen.space +
        "; Max-Age=60; Path=/pilot; HttpOnly; SameSite=Lax" +
        (origin.startsWith("https:") ? "; Secure" : ""),
    );
  }

  return redirect(response.url);
}
