import { Effect, Schema, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { InspectorAction } from "./agents.ts";
import { BrowserSnapshot, RequestRejected, submit, workspace } from "./api.ts";
import { overdue, channels, Change, Thread, Channel } from "./inbox.ts";
import { AgentClient } from "./onboarding.ts";
import { clientFor, delivery, status, traceEvents } from "./trace.ts";

const View = Schema.Literals([
  "Inspector",
  "Approvals",
  "People",
  "Connections",
  "Traces",
  "Connect",
  "Feedback",
]);

export const filters = [
  "All",
  "Waiting",
  "Overdue",
  "Failed",
  "Answered",
  "Accepted",
  "Update",
  "Closed",
] as const;

export const Filter = Schema.Literals(filters);

export const DemoChannel = Schema.Literals(channels);

export const Model = Schema.Struct({
  ...BrowserSnapshot.fields,
  saving: Schema.Boolean,
  offline: Schema.Boolean,
  view: View,
  filter: Filter,
  channel: Schema.NullOr(Channel),
  replying: Schema.Boolean,
  search: Schema.String,
  selected: Schema.NullOr(Schema.String),
  eventIndex: Schema.NullOr(Schema.Int),
  drafts: Schema.Record(Schema.String, Schema.String),
  asking: Schema.Boolean,
  destination: DemoChannel,
  question: Schema.String,
  error: Schema.NullOr(Schema.String),
  tools: Schema.Boolean,
  client: AgentClient,
  copied: Schema.NullOr(Schema.String),
});

export type Model = typeof Model.Type;

/** Search only the events in the already loaded workspace. */
export function visibleThreads(
  model: Pick<Model, "threads" | "filter" | "channel" | "search"> & { readonly fetchedAt?: number },
) {
  const query = model.search.toLowerCase().trim();
  const terms = query.split(/\s+/);

  return model.threads.filter((thread) => {
    if (model.filter === "Overdue") {
      if (!overdue(thread, model.fetchedAt ?? 0)) return false;
    } else if (model.filter === "Failed") {
      if (delivery(thread).outcome !== "Failed") return false;
    } else if (model.filter !== "All" && model.filter !== status(thread)) return false;

    if (model.channel && model.channel !== thread.channel) return false;

    if (!query) return true;

    const text = [
      "#" + thread.channel,
      status(thread),
      thread.id,
      thread.to,
      ...[thread.question, ...thread.replies, ...(thread.comments ?? [])].flatMap((m) => [
        ...(m.labels ?? []),
        ...Object.values(m.metadata ?? {}),
        m.source?.locator,
        m.source?.revision,
        m.source?.date,
        ...(m.additionalSources ?? []).flatMap((s) => [
          s.title,
          s.excerpt,
          s.locator,
          s.revision,
          s.date,
        ]),
      ]),
      ...traceEvents(thread).flatMap((event) => [
        event.actor,
        event.actor === "Sidebar" ? "" : clientFor(event.actor),
        event.action,
        event.detail,
        event.message?.source?.title,
        event.message?.source?.excerpt,
      ]),
    ]
      .join(" ")
      .toLowerCase();

    return terms.every((term) => text.includes(term));
  });
}

/** Inspector messages. Exported for scene tests. */
export const Msg = UiSchema.TaggedEnum({
  Acted: { access: InspectorAction },
  Refreshed: { snapshot: BrowserSnapshot },
  Offline: {},
  PickedView: { view: View },
  InspectedOwner: { owner: Schema.String },
  PickedFilter: { filter: Filter },
  FilteredChannel: { channel: Schema.NullOr(Channel) },
  ToggledReply: {},
  ToggledTools: {},
  Searched: { search: Schema.String },
  PickedThread: { id: Schema.String, eventIndex: Schema.NullOr(Schema.Int) },
  WentBack: {},
  StartedQuestion: {},
  PickedChannel: { channel: DemoChannel },
  EditedQuestion: { value: Schema.String },
  EditedReply: { id: Schema.String, value: Schema.String },
  Submitted: { change: Change },
  Saved: { thread: Thread, change: Change },
  Failed: { reason: Schema.String },
  PickedClient: { client: AgentClient },
  RequestedCopy: { key: Schema.String, text: Schema.String },
  Copied: { key: Schema.String },
  CopyFailed: {},
});

export class Save extends Command.Service<Save>()("sidebar/Save", {
  args: { change: Change },
  success: Msg,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ change }) =>
      submit(change).pipe(
        Effect.match({
          onSuccess: (thread) => Msg.Saved({ thread, change }),
          onFailure: (error) =>
            Msg.Failed({
              reason:
                error instanceof RequestRejected && error.status === 409
                  ? "This question was closed in another tab. Reload to see the latest replies."
                  : "Couldn’t save this change. Check the connection and try again.",
            }),
        }),
      ),
    ),
  );
}

export class Access extends Command.Service<Access>()("sidebar/Access", {
  args: { access: InspectorAction },
  success: Msg,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ access }) =>
      workspace(access).pipe(
        Effect.match({
          onSuccess: (snapshot) => Msg.Refreshed({ snapshot }),
          onFailure: (error) =>
            Msg.Failed({
              reason:
                error instanceof RequestRejected && error.status === 409
                  ? "This item changed. Check the latest version before trying again."
                  : "Couldn’t save. Check the connection and try again.",
            }),
        }),
      ),
    ),
  );
}

/** The clipboard write starts inside the click's listener, while it still has user activation. */
export class Copy extends Command.Service<Copy>()("sidebar/Copy", {
  args: { key: Schema.String, text: Schema.String },
  success: Msg,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ key, text }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
        Effect.match({
          onSuccess: () => Msg.Copied({ key }),
          onFailure: () => Msg.CopyFailed(),
        }),
      ),
    ),
  );
}

/** Poll only visible tabs. Slow down on idle or failed requests and recover on change. */
export const updates = Subscription.make(
  "workspace",
  Stream.unfold({ previous: "", delay: 3000 }, (state) =>
    Effect.gen(function* () {
      yield* Effect.sleep(state.delay);

      while (document.hidden) yield* Effect.sleep(3000);

      const message = yield* workspace().pipe(
        Effect.match({
          onSuccess: (snapshot) => Msg.Refreshed({ snapshot }),
          onFailure: () => Msg.Offline(),
        }),
      );

      const previous = Msg.guards.Refreshed(message)
        ? JSON.stringify({ ...message.snapshot, fetchedAt: undefined })
        : "offline";

      const delay = previous === state.previous ? Math.min(30000, state.delay * 2) : 3000;

      return [message, { previous, delay }] as const;
    }),
  ),
);
