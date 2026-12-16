import { Clock, Effect, Schema } from "effect";
import { Snapshot, type InspectorAction } from "./agents.ts";
import { type Change, Thread, Name, Id, Person } from "./inbox.ts";
import { DirectoryAgentView } from "./view.ts";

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

/**
 * The roster fields are optional so the inspector still works against servers
 * that only send the signed-in person's own state.
 */
const ServerSnapshot = Schema.Struct({
  ...Snapshot.fields,
  people: Schema.optionalKey(Schema.Array(Person)),
  directory: Schema.optionalKey(Schema.Array(DirectoryAgentView)),
});

/** What the inspector receives: the server's response, this tab's origin and when it was read. */
export const BrowserSnapshot = Schema.Struct({
  ...ServerSnapshot.fields,
  origin: Schema.String,
  fetchedAt: Schema.Finite,
});

export type BrowserSnapshot = typeof BrowserSnapshot.Type;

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
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSnapshot))),
      Effect.flatMap((response) =>
        Effect.map(Clock.currentTimeMillis, (fetchedAt): BrowserSnapshot => {
          const snapshot = { ...response, origin: globalThis.location?.origin ?? "", fetchedAt };

          if (params.has("feedback")) return { ...snapshot, openFeedback: true };

          return Schema.is(Id)(thread) ? { ...snapshot, selectedId: thread } : snapshot;
        }),
      ),
    );
  });

/** Return the updated thread after a successful write. */
export const submit = (change: Change) =>
  request({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Thread))));
