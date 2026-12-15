import { Redacted, Schema } from "effect";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { bearer, readGrant } from "../../../scripts/grant.ts";
import {
  Cursor,
  eventRequest,
  extension,
  PollResult,
  protocol,
  questionEvent,
  subscriptionRequest,
} from "../../../src/events.ts";
import { binding, type WakeAction, WakeResult } from "../../../src/wake.ts";
import { ClientFailure, unavailable } from "../failure.ts";
import { writePrivate, type Selection } from "../profiles.ts";
import { accountId, type Consent } from "./policy.ts";

const decodeWake = Schema.decodeSync(Schema.fromJsonString(WakeResult));

const access = () =>
  new ClientFailure({
    code: "NotConnected",
    message: "The grant or wake policy is unavailable. Check Connections in Sidebar.",
  });

const rpc = {
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.Literal(1),
};

const discover = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      ...rpc,
      result: Schema.Struct({
        resultType: Schema.Literal("complete"),
        supportedVersions: Schema.Array(Schema.String),
        capabilities: Schema.Struct({
          extensions: Schema.Struct({ [extension]: Schema.Struct({}) }),
        }),
      }),
    }),
  ),
);

const list = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      ...rpc,
      result: Schema.Struct({
        resultType: Schema.Literal("complete"),
        events: Schema.Array(
          Schema.Struct({ name: Schema.String, delivery: Schema.Array(Schema.String) }),
        ),
      }),
    }),
  ),
);

const page = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ ...rpc, result: PollResult })),
);

const lease = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      ...rpc,
      result: Schema.Struct({
        resultType: Schema.Literal("complete"),
        id: Schema.String,
        refreshBefore: Schema.String,
      }),
    }),
  ),
);

const bookmark = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      account: binding,
      fingerprint: binding,
      cursor: Cursor,
    }),
  ),
);

export function connection(profile: Selection, consent: Consent) {
  const { account, fingerprint } = consent;
  const file = join(profile.directory, "cursor.json");

  async function post(
    path: "/mcp" | "/api/v1/wake",
    input: { body: string; headers: Record<string, string> },
    parent: AbortSignal,
  ) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(4500)]);
    const grant = await readGrant(profile.file);

    if (accountId(profile, grant.origin, grant.clientId) !== account) throw access();
    const { base, clientId, key } = await bearer(profile.file, signal);

    if (accountId(profile, base, clientId) !== account) throw access();

    const response = await fetch(base + path, {
      method: "POST",
      signal,
      redirect: "error",
      headers: { ...input.headers, authorization: "Bearer " + Redacted.value(key) },
      body: input.body,
    });

    if (response.status === 401 || response.status === 403) throw access();

    if (response.status === 409)
      throw new ClientFailure({
        code: "Conflict",
        message: "The question or wake policy changed. Check Sidebar before retrying.",
      });

    if (!response.ok)
      throw unavailable("Sidebar is unavailable. The inbox will retain pending work.");

    return response.text();
  }

  return {
    async wake(input: WakeAction, signal: AbortSignal) {
      const result = decodeWake(
        await post(
          "/api/v1/wake",
          {
            body: JSON.stringify(input),
            headers: { "content-type": "application/json" },
          },
          signal,
        ),
      );

      if (
        WakeResult.guards.State(result) &&
        result.status &&
        result.status.policy.fingerprint !== fingerprint
      )
        throw access();

      return result;
    },

    async negotiate(signal: AbortSignal) {
      const { result } = discover(await post("/mcp", eventRequest("server/discover"), signal));

      if (result.supportedVersions.includes(protocol)) {
        const names = list(await post("/mcp", eventRequest("events/list"), signal));

        if (
          names.result.events.some(
            ({ name, delivery }) => name === questionEvent && delivery.includes("poll"),
          )
        )
          return;
      }

      throw new ClientFailure({
        code: "Unsupported",
        message: "This installation does not offer compatible question events.",
      });
    },

    async cursor() {
      const last = await readFile(file, "utf8")
        .then(bookmark)
        .catch(() => undefined);

      return last && last.account === account && last.fingerprint === fingerprint
        ? last.cursor
        : null;
    },

    async poll(cursor: string | null, signal: AbortSignal) {
      const { result } = page(await post("/mcp", eventRequest("events/poll", cursor), signal));

      if (result.events.some((item) => item.eventId !== item.data.threadId)) throw access();

      return result;
    },

    async subscribe(url: string, secret: string, cursor: string | null, signal: AbortSignal) {
      const request = subscriptionRequest(url, { cursor, secret });

      return lease(await post("/mcp", request, signal)).result;
    },

    async unsubscribe(url: string) {
      await post("/mcp", subscriptionRequest(url), AbortSignal.timeout(1800));
    },

    async checkpoint(cursor: string) {
      await writePrivate(file, JSON.stringify({ account, fingerprint, cursor }));
    },
  };
}

export type Connection = ReturnType<typeof connection>;
