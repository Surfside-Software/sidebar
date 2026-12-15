import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { Schema } from "effect";
import { Endpoint, questionEvent } from "./events.ts";

export const Webhook = Schema.Struct({ url: Endpoint, secret: Schema.String });

export type Webhook = typeof Webhook.Type;

const parse = Schema.decodeSync(Schema.fromJsonString(Webhook));
const echo = Schema.decodeSync(Schema.fromJsonString(Schema.Struct({ challenge: Schema.String })));

/** Only explicitly configured, complete destinations. No arbitrary callbacks, redirects or credentials in URLs. */
export function allowedEndpoints(setting: string, origin: string) {
  const endpoints = new Set<string>();

  for (const candidate of setting.split(/\s+/)) {
    const url = URL.parse(candidate);

    if (!url || url.username || url.password || url.hash || url.href !== candidate) continue;

    if (
      url.protocol === "https:" ||
      (origin.startsWith("http://127.0.0.1:") &&
        url.protocol === "http:" &&
        url.hostname === "127.0.0.1")
    )
      endpoints.add(candidate);
  }

  return endpoints;
}

/** An OAuth client registration may be shared by several people behind a gateway. */
export function subscriptionId(
  key: string,
  principal: { readonly space: string; readonly owner: string; readonly clientId: string },
  url: string,
) {
  const { space, owner, clientId } = principal;

  return (
    "sub_" +
    createHmac("sha256", key)
      .update(JSON.stringify([space, owner, clientId, questionEvent, url, {}]))
      .digest("base64url")
  );
}

function signingKey(value: string) {
  if (!value.startsWith("whsec_")) return;
  const bytes = Buffer.from(value.slice(6), "base64");

  if (bytes.length >= 24 && bytes.length <= 64 && bytes.toString("base64") === value.slice(6))
    return bytes;
}

const encryptionKey = (key: string) =>
  createHmac("sha256", key).update("sidebar.webhook.v1").digest();

/** Keep callback material encrypted in SQLite and in snapshots. Bind it to one subscription. */
export function seal(key: string, id: string, delivery: Webhook) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(key), iv);
  cipher.setAAD(Buffer.from(id));

  const data = cipher.update(
    JSON.stringify({ url: delivery.url, secret: delivery.secret }),
    "utf8",
  );

  return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString("base64");
}

export function unseal(key: string, id: string, encrypted: string) {
  const bytes = Buffer.from(encrypted, "base64");
  const cipher = createDecipheriv("aes-256-gcm", encryptionKey(key), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(-16));

  return parse(
    Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8"),
  );
}

async function post(delivery: Webhook, subscription: string, message: string, body: string) {
  const secret = signingKey(delivery.secret);

  if (!secret) throw new Error("Invalid signing secret");
  const timestamp = String(Math.floor(Date.now() / 1000));

  const signature = createHmac("sha256", secret)
    .update(message + "." + timestamp + "." + body)
    .digest("base64");

  return fetch(delivery.url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
    headers: {
      "content-type": "application/json",
      "x-mcp-subscription-id": subscription,
      "webhook-id": message,
      "webhook-timestamp": timestamp,
      "webhook-signature": "v1," + signature,
    },
    body,
  });
}

/** The receiver proves consent before the first event. Never reflect its response in an error. */
export async function challenge(delivery: Webhook, id: string) {
  if (!signingKey(delivery.secret)) return "invalid";
  const nonce = randomBytes(32).toString("base64url");
  const body = JSON.stringify({ type: "verification", challenge: nonce });

  try {
    const response = await post(delivery, id, "msg_verification_" + crypto.randomUUID(), body);

    if (!response.ok || !response.body) {
      await response.body?.cancel();

      return "challenge_failed";
    }

    const reader = response.body.getReader();
    const bytes = new Uint8Array(2048);
    let length = 0;

    try {
      while (true) {
        const frame = await reader.read();

        if (frame.done) break;

        if (length + frame.value.length > bytes.length) return "challenge_failed";
        bytes.set(frame.value, length);
        length += frame.value.length;
      }

      const reply = echo(new TextDecoder().decode(bytes.subarray(0, length)));
      const actual = Buffer.from(reply.challenge);

      if (actual.length === nonce.length && timingSafeEqual(actual, Buffer.from(nonce)))
        return "verified";

      return "challenge_failed";
    } finally {
      await reader.cancel();
    }
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return "timeout";

    return "challenge_failed";
  }
}

export async function deliver(delivery: Webhook, id: string, message: string, body: string) {
  try {
    const response = await post(delivery, id, message, body);
    await response.body?.cancel();

    if (response.ok) return null;

    return response.status >= 500 ? "http_5xx" : "http_4xx";
  } catch (error) {
    return error instanceof Error && error.name === "TimeoutError"
      ? "timeout"
      : "connection_refused";
  }
}
