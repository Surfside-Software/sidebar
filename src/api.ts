import { Effect, Schema } from "effect";
import { type Change, Thread } from "./inbox.ts";

class InboxUnavailable extends Schema.TaggedError<
  InboxUnavailable,
  { readonly brand: unique symbol }
>()("InboxUnavailable", {}) {}

export class RequestRejected extends Schema.TaggedError<
  RequestRejected,
  { readonly brand: unique symbol }
>()("RequestRejected", { status: Schema.Int }) {}

const request = (options: RequestInit) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) => fetch("/api/inbox", { ...options, signal }),
      catch: () => new InboxUnavailable(),
    });

    if (!response.ok) return yield* new RequestRejected({ status: response.status });

    return yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new InboxUnavailable(),
    });
  });

/** Load the demo inbox, validating every record before mounting. */
export const loadInbox = request({}).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Thread)))),
);

/** Return the updated thread after a successful write. */
export const submit = (change: Change) =>
  request({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Thread))));
