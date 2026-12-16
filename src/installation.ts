import { Redacted, Schema } from "effect";
import { Email, TestEmail } from "./directory.ts";
import { Name } from "./inbox.ts";
import { hosted, Signup } from "./hosting.ts";

const Config = Schema.Struct({
  APP_STAGE: Schema.Literals(["development", "staging", "production", "standalone"]),
  PILOT_SECRET: Schema.String.check(Schema.isMinLength(32)),
  SIDEBAR_OWNER: Email,
  SIDEBAR_TURNSTILE_SITE_KEY: Schema.optionalKey(Schema.String),
  SIDEBAR_TURNSTILE_SECRET: Schema.optionalKey(Schema.String),
  SIDEBAR_SIGNUP: Schema.optionalKey(Signup),
  SIDEBAR_HANDLE: Name,
  SIDEBAR_ORIGIN: Schema.String,
  SIDEBAR_FROM: Schema.optionalKey(Email),
  SIDEBAR_OAUTH_REDIRECT_HOSTS: Schema.optionalKey(Schema.String),
});

type Bindings = {
  APP_STAGE: string;
  MAILBOX?: Fetcher;
  MAIL?: SendEmail;
};

export interface Installation {
  readonly local: boolean;
  readonly origin: string;
  readonly oauthRedirectHosts: ReadonlySet<string>;
  readonly owner: string;
  readonly signup: typeof Signup.Type;
  readonly handle: string;
  readonly secret: string;
  readonly turnstile: { siteKey: string; secret: Redacted.Redacted<string> } | undefined;
  readonly send: (
    email: string,
    content: { subject: string; text: string },
    code?: string,
  ) => Promise<void>;
}

/** The synthetic mailbox and demo are impossible to select on a hosted origin. */
export function installation(env: Bindings, url: URL): Installation | undefined {
  if (!Schema.is(Config)(env)) return;
  const local = env.APP_STAGE === "development";
  const origin = env.SIDEBAR_ORIGIN;
  const mailbox = env.MAILBOX;
  const mail = env.MAIL;
  const from = env.SIDEBAR_FROM;
  const siteKey = env.SIDEBAR_TURNSTILE_SITE_KEY;
  const secret = env.SIDEBAR_TURNSTILE_SECRET;

  if (Boolean(siteKey) !== Boolean(secret)) return;

  if (local) {
    if (
      !["127.0.0.1", "localhost"].includes(url.hostname) ||
      !mailbox ||
      !Schema.is(TestEmail)(env.SIDEBAR_OWNER)
    )
      return;
  } else {
    if (origin !== url.origin || !from || Schema.is(TestEmail)(env.SIDEBAR_OWNER)) return;

    if (env.APP_STAGE === "staging" || env.APP_STAGE === "production") {
      const site = hosted[env.APP_STAGE];

      if (
        !mail ||
        mailbox ||
        origin !== "https://" + site.domain ||
        from !== "login@" + site.sender
      )
        return;
    }

    if (
      env.APP_STAGE === "standalone" &&
      (!mailbox || (url.protocol !== "https:" && url.hostname !== "127.0.0.1"))
    )
      return;
  }

  return {
    local,
    origin: local ? url.origin : origin,
    oauthRedirectHosts: new Set(
      (env.SIDEBAR_OAUTH_REDIRECT_HOSTS ?? "")
        .split(",")
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    ),
    owner: env.SIDEBAR_OWNER,
    signup: env.SIDEBAR_SIGNUP ?? "invite",
    handle: env.SIDEBAR_HANDLE,
    secret: env.PILOT_SECRET,
    turnstile: siteKey && secret ? { siteKey, secret: Redacted.make(secret) } : undefined,
    async send(email, content, code) {
      if (local && mailbox && Schema.is(TestEmail)(email)) {
        const suffix = content.subject === "Invitation to Sidebar" ? ".invite" : ".connection";
        const name = email.split("@")[0] + (code ? "" : suffix);

        const response = await mailbox.fetch("https://mail.invalid/" + name, {
          method: "POST",
          body: code ?? content.text,
        });

        if (response.ok) return;
      } else if (!local && from && !Schema.is(TestEmail)(email)) {
        if (mail) {
          await mail.send({ from, to: email, ...content });

          return;
        }

        if (mailbox) {
          const response = await mailbox.fetch("https://mail.invalid/send", {
            method: "POST",
            body: JSON.stringify({ to: email, ...content }),
          });

          if (response.ok) return;
        }
      }

      throw new Error("Mail delivery unavailable");
    },
  };
}
