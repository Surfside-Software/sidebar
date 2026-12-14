import { Effect, Schema } from "effect";
import { Snapshot, type SetAccess } from "./agents.ts";
import { type Change, Thread } from "./inbox.ts";

class InboxUnavailable extends Schema.TaggedError<
  InboxUnavailable,
  { readonly brand: unique symbol }
>()("InboxUnavailable", {}) {}

export class RequestRejected extends Schema.TaggedError<
  RequestRejected,
  { readonly brand: unique symbol }
>()("RequestRejected", { status: Schema.Int }) {}

const request = (options: RequestInit, path = "/api/inbox") =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch(path, { ...options, signal }),
      catch: () => new InboxUnavailable(),
    });

    if (response.status === 401 && path === "/pilot/workspace") {
      location.replace("/connect");

      return yield* Effect.never;
    }

    if (!response.ok) return yield* new RequestRejected({ status: response.status });

    return yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new InboxUnavailable(),
    });
  });

/** Read the inspector snapshot or change one local client's access. */
export const workspace = (access?: typeof SetAccess.Type) =>
  request(
    access
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(access),
        }
      : {},
    globalThis.location?.search === "?pilot" ? "/pilot/workspace" : "/api/workspace",
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Snapshot))));

/** Return the updated thread after a successful write. */
export const submit = (change: Change) =>
  request({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Thread))));
