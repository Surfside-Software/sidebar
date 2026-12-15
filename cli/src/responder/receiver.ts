import { Schema } from "effect";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Cursor, Occurrence } from "../../../src/events.ts";
import { binding } from "../../../src/wake.ts";
import { writePrivate, type Selection } from "../profiles.ts";
import type { Connection } from "./delivery.ts";
import type { Consent, Receiver } from "./policy.ts";

const parse = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literal("verification"),
        challenge: Schema.String.check(Schema.isMaxLength(256)),
      }),
      Schema.Struct({ type: Schema.Literal("gap"), cursor: Cursor }),
      Schema.Struct({ ...Occurrence.fields, cursor: Cursor }),
    ]),
  ),
  { onExcessProperty: "error" },
);

const decode = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      fingerprint: binding,
      expires: Schema.Int,
    }),
  ),
);

const lease = (profile: Selection) => join(profile.directory, "receiver.json");

export async function deliveryMode(profile: Selection, consent: Consent) {
  if (!consent.policy.webhook) return "poll";

  const current = await readFile(lease(profile), "utf8")
    .then(decode)
    .catch(() => undefined);

  return current && current.fingerprint === consent.fingerprint && current.expires > Date.now()
    ? "signed webhook and poll"
    : "poll, no webhook lease";
}

const reject = () => new Response(null, { status: 400 });
const accepted = () => new Response(null, { status: 204 });
const encode = (text: string) => new TextEncoder().encode(text);

function listener(config: Receiver, alert: () => void) {
  const key = randomBytes(32);
  const secret = "whsec_" + key.toString("base64");
  const path = new URL(config.url).pathname;
  const seen = new Set<string>();
  let verified = "";
  let subscription = "";

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: config.port,
    development: false,
    idleTimeout: 5,
    maxRequestBodySize: 8192,
    error: reject,
    async fetch(request) {
      const url = new URL(request.url);

      if (request.method !== "POST" || url.pathname !== path || url.search) return reject();

      const header = (name: string) => request.headers.get(name) ?? "";
      const id = header("webhook-id");
      const time = header("webhook-timestamp");
      const sub = header("x-mcp-subscription-id");

      if (
        !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
        !sub ||
        !/^\d{10}$/.test(time) ||
        Math.abs(Date.now() / 1000 - Number(time)) > 300
      )
        return reject();

      const bytes = new Uint8Array(await request.arrayBuffer());

      const mac = createHmac("sha256", key)
        .update(id + "." + time + ".")
        .update(bytes)
        .digest("base64");

      const expected = encode("v1," + mac);

      if (
        !header("webhook-signature")
          .split(" ")
          .some((value) => {
            const candidate = encode(value);

            return candidate.length === expected.length && timingSafeEqual(candidate, expected);
          })
      )
        return reject();

      const item = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

      if ("challenge" in item) {
        verified = sub;

        return Response.json({ challenge: item.challenge });
      }

      if (sub !== subscription || ("eventId" in item && item.eventId !== item.data.threadId))
        return reject();

      if (seen.has(id)) return accepted();
      seen.add(id);

      if (seen.size > 512) {
        const first = seen.values().next().value;

        if (first) seen.delete(first);
      }

      // Only nudge the authenticated inbox reader. No callback content, position or authority goes to a host.
      alert();

      return accepted();
    },
  });

  return {
    async register(remote: Connection, cursor: string | null, signal: AbortSignal) {
      const result = await remote.subscribe(config.url, secret, cursor, signal);
      const expires = Date.parse(result.refreshBefore);

      if (!verified || result.id !== verified || !Number.isFinite(expires) || expires <= Date.now())
        throw new Error("No verified subscription");
      subscription = result.id;

      return Math.min(expires, Date.now() + 300000);
    },
    async stop(remote: Connection) {
      await server.stop(true);

      if (subscription) await remote.unsubscribe(config.url).catch(() => undefined);
    },
  };
}

/** A private, optional latency optimization. Polling and durable reconciliation remain available. */
export function receiver(
  profile: Selection,
  config: Receiver,
  fingerprint: string,
  remote: Connection,
) {
  let current: ReturnType<typeof listener> | undefined;
  let renewal = 0;
  let notice = new AbortController();

  async function stop() {
    const active = current;
    current = undefined;
    notice = new AbortController();
    renewal = 0;
    await rm(lease(profile), { force: true }).catch(() => undefined);
    await active?.stop(remote);
  }

  return {
    stop,
    get signal() {
      return notice.signal;
    },
    async ensure(cursor: string | null, signal: AbortSignal) {
      if (notice.signal.aborted) notice = new AbortController();

      if (Date.now() < renewal) return;

      try {
        current ??= listener(config, () => notice.abort());
        const expires = await current.register(remote, cursor, signal);
        await writePrivate(lease(profile), JSON.stringify({ fingerprint, expires }));
        renewal = expires - 60000;
      } catch {
        await stop();
        renewal = Date.now() + 60000;
      }
    },
  };
}
