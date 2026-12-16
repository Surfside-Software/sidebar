import { Redacted, Schema } from "effect";
import type { Installation } from "./installation.ts";

const Token = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048));
const Verified = Schema.Struct({ success: Schema.Literal(true), hostname: Schema.String });

/** A failed challenge, malformed reply or unavailable verifier all deny code issuance. */
export async function verifiedChallenge(config: Installation, form: FormData) {
  if (!config.turnstile) return true;
  const response = form.get("cf-turnstile-response");

  if (!Schema.is(Token)(response)) return false;

  const result = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: Redacted.value(config.turnstile.secret), response }),
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  })
    .then((reply) => (reply.ok ? reply.json() : null))
    .catch(() => null);

  return Schema.is(Verified)(result) && result.hostname === new URL(config.origin).hostname;
}
