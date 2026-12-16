import { Schema } from "effect";
import { Email, TestEmail } from "../src/directory.ts";
import { Signup } from "../src/hosting.ts";
import { Name } from "../src/inbox.ts";

export const address = Email.check(Schema.makeFilter((value) => !Schema.is(TestEmail)(value)));

const secureUrl = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return (
      !!url &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
    );
  }),
);

export const Config = Schema.Struct({
  SIDEBAR_ORIGIN: secureUrl.check(Schema.makeFilter((value) => new URL(value).origin === value)),
  SIDEBAR_SECRET: Schema.String.check(Schema.isMinLength(32)),
  SIDEBAR_OWNER: address,
  SIDEBAR_HANDLE: Name,
  SIDEBAR_TURNSTILE_SITE_KEY: Schema.optionalKey(Schema.String),
  SIDEBAR_TURNSTILE_SECRET: Schema.optionalKey(Schema.String),
  SIDEBAR_SIGNUP: Schema.optionalKey(Signup),
  SIDEBAR_FROM: address,
  SIDEBAR_OAUTH_REDIRECT_HOSTS: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8192))),
  SIDEBAR_MAIL_URL: secureUrl,
  SIDEBAR_WEBHOOK_URLS: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8192))),
  SIDEBAR_MAIL_TOKEN: Schema.String.check(Schema.isMinLength(1)),
}).check(
  Schema.makeFilter(
    (config) =>
      Boolean(config.SIDEBAR_TURNSTILE_SITE_KEY) === Boolean(config.SIDEBAR_TURNSTILE_SECRET),
  ),
);
