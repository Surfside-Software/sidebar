import { developmentGrant } from "./development.ts";
import { readFile } from "node:fs/promises";
import { Effect, Option, Redacted, Schema } from "effect";
import { AgentError, LocalKeys, type Operation, Reason } from "../src/agents.ts";
import type { LocalClient } from "../src/inbox.ts";

const test = process.argv.includes("--test-workspace");
const url = test ? "http://127.0.0.1:4173/api/agent" : "http://127.0.0.1:5173/api/agent";

const file = new URL(
  test ? "../.local/test-agents.json" : "../.local/agents.json",
  import.meta.url,
);

const unavailable = () => new AgentError({ message: "Local workspace unavailable" });
const decodeKeys = Schema.decodeUnknownEffect(Schema.fromJsonString(LocalKeys));

const parseReason = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ message: Reason })),
);

/** Both local transports authenticate each request against the current launcher. */
export const request = Effect.fnUntraced(function* (name: LocalClient, operation: Operation) {
  const index = process.argv.indexOf("--pilot");

  if (index >= 0) {
    const { remote } = yield* Effect.tryPromise({
      try: () => import("./remote.ts"),
      catch: unavailable,
    });

    return yield* remote(developmentGrant(process.argv[index + 1]), operation);
  }

  const keys = yield* Effect.tryPromise({
    try: () => readFile(file, "utf8"),
    catch: unavailable,
  }).pipe(Effect.flatMap(decodeKeys), Effect.mapError(unavailable));

  const key = Redacted.make(keys[name]);

  const { ok, text } = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + Redacted.value(key),
        },
        body: JSON.stringify(operation),
      });

      return { ok: response.ok, text: await response.text() };
    },
    catch: unavailable,
  }).pipe(Effect.timeout("5 seconds"), Effect.mapError(unavailable));

  if (!ok) {
    const error = parseReason(text);

    return yield* Option.isSome(error) ? new AgentError(error.value) : unavailable();
  }

  return text;
});
