import { Effect, Schema } from "effect";
import { Snapshot, type InspectorAction } from "./agents.ts";
import { type Change, Thread, Name, Id } from "./inbox.ts";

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

    if (
      (response.status === 401 || response.status === 403) &&
      path.startsWith("/pilot/workspace")
    ) {
      const params = new URLSearchParams(location.search);
      params.delete("pilot");
      location.replace("/connect?" + params.toString());

      return yield* Effect.never;
    }

    if (response.status === 404 && path === "/api/workspace") {
      location.replace("/pilot");

      return yield* Effect.never;
    }

    if (!response.ok) return yield* new RequestRejected({ status: response.status });

    return yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new InboxUnavailable(),
    });
  });

/** Keep every mutation bound to the workspace selected in this tab. */
export const workspace = (access?: typeof InspectorAction.Type) =>
  Effect.suspend(() => {
    const params = new URLSearchParams(globalThis.location?.search);
    const space = params.get("workspace");
    const thread = params.get("thread");

    const path = params.has("pilot")
      ? "/pilot/workspace" + (Schema.is(Name)(space) ? "?workspace=" + space : "")
      : "/api/workspace";

    return request(
      access
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(access),
          }
        : {},
      path,
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Snapshot))),
      Effect.map((snapshot) => {
        if (params.has("feedback")) return { ...snapshot, openFeedback: true };

        return Schema.is(Id)(thread) ? { ...snapshot, selectedId: thread } : snapshot;
      }),
    );
  });

/** Return the updated thread after a successful write. */
export const submit = (change: Change) =>
  request({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Thread))));
