import { createHmac, timingSafeEqual } from "node:crypto";
import { Schema } from "effect";

const Token = Schema.String.check(Schema.isPattern(/^[\w-]{43}\.\d{13}\.[\w-]{43}$/));

const sign = (secret: string, value: string) =>
  createHmac("sha256", secret).update(value).digest("base64url");

/** Neither the link nor the suppression list needs a readable email address. */
export const recipientKey = (secret: string, email: string) => sign(secret, "recipient:" + email);

/** Invitation recipients can opt out for 30 days after delivery. */
export function unsubscribeLink(origin: string, secret: string, recipient: string) {
  const payload = recipient + "." + (Date.now() + 30 * 24 * 3600_000);

  return origin + "/unsubscribe?token=" + payload + "." + sign(secret, "unsubscribe:" + payload);
}

/** Only a signed, unexpired link can select an address to suppress. */
export function unsubscribeRecipient(secret: string, token: string | null) {
  if (!Schema.is(Token)(token)) return;
  const [recipient, expires, signature] = token.split(".");

  if (!recipient || !signature || Number(expires) <= Date.now()) return;
  const expected = sign(secret, "unsubscribe:" + recipient + "." + expires);

  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return;

  return recipient;
}
