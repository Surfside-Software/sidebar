import { Layer, Schema } from "effect";
import { Component } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { BrowserSnapshot } from "./api.ts";
import { Change } from "./inbox.ts";
import {
  Access,
  Copy,
  DemoChannel,
  Model,
  Msg,
  Save,
  updates,
  visibleThreads,
} from "./inspector-model.ts";
import { Draft, EventSummary, inspectorView } from "./inspector-view.ts";
import { traceEvents } from "./trace.ts";

const focusDraft = HtmlCommand.focus(Draft, () => Component.noop);

const clearSelection = {
  selected: null,
  eventIndex: null,
  tools: false,
  asking: false,
  replying: false,
  error: null,
};

export const Inbox = Html.component({
  name: "Inbox",
  props: BrowserSnapshot,
  model: Model,
  message: Msg,
})
  .make({
    init: ($) => ({
      ...$.props,
      saving: false,
      offline: false,
      view: $.props.openFeedback
        ? "Feedback"
        : $.props.owner && !$.props.connections.length
          ? "Connect"
          : "Inspector",
      filter: "All",
      channel: null,
      replying: false,
      selected: $.props.selectedId ?? null,
      eventIndex: null,
      search: "",
      drafts: {},
      asking: false,
      question: "",
      destination: "review",
      error: null,
      tools: false,
      client: "codex",
      copied: null,
    }),
    subscriptions: ({ model }) => (model.asking || model.replying || model.saving ? [] : [updates]),
    update: {
      Acted: ($, { access }) =>
        $.evolve({ saving: true, error: null }).run(Access.make({ access })),
      Refreshed: ($, { snapshot }) => $.evolve({ ...snapshot, saving: false, offline: false }),
      Offline: ($) => $.evolve({ offline: true }),
      ToggledTools: ($) => $.evolve({ tools: !$.model.tools }),
      PickedView: ($, { view }) =>
        $.evolve({ view, asking: false, replying: false, tools: false, error: null, copied: null }),
      PickedClient: ($, { client }) => $.evolve({ client, copied: null, error: null }),
      RequestedCopy: ($, { key, text }) => $.evolve({ error: null }).run(Copy.make({ key, text })),
      Copied: ($, { key }) => $.evolve({ copied: key }),
      CopyFailed: ($) =>
        $.evolve({
          copied: null,
          error: "Couldn’t copy. Select the text and copy it yourself.",
        }),
      InspectedOwner: ($, { owner }) =>
        $.evolve({
          ...clearSelection,
          view: "Inspector",
          filter: "All",
          channel: null,
          search: owner,
        }),
      PickedFilter: ($, { filter }) => $.evolve({ ...clearSelection, filter, tools: true }),
      FilteredChannel: ($, { channel }) => $.evolve({ ...clearSelection, channel, tools: true }),
      Searched: ($, { search }) => $.evolve({ ...clearSelection, search }),
      PickedThread: ($, { id, eventIndex }) => {
        const hidden =
          $.model.view === "Approvals" && !visibleThreads($.model).some((row) => row.id === id);

        const selected = $.evolve({
          view: "Inspector",
          ...(hidden ? { filter: "All" as const, channel: null, search: "" } : undefined),
          selected: id,
          eventIndex,
          asking: false,
          error: null,
          tools: false,
          replying: !!$.model.drafts[id],
        });

        return eventIndex === null
          ? selected
          : selected.run(
              HtmlCommand.focus(EventSummary.at(String(eventIndex)), () => Component.noop),
            );
      },
      WentBack: ($) => $.evolve({ asking: false, tools: false, error: null }),
      ToggledReply: ($) => {
        const next = $.evolve({ replying: !$.model.replying, error: null });

        return $.model.replying ? next : next.run(focusDraft);
      },
      StartedQuestion: ($) =>
        $.evolve({
          asking: true,
          tools: false,
          error: null,
          destination: Schema.is(DemoChannel)($.model.channel)
            ? $.model.channel
            : $.model.destination,
        }).run(focusDraft),
      PickedChannel: ($, { channel }) => $.evolve({ destination: channel }),
      EditedQuestion: ($, { value }) => $.evolve({ question: value }),
      EditedReply: ($, { id, value }) => $.evolve({ drafts: { ...$.model.drafts, [id]: value } }),
      Submitted: ($, { change }) =>
        $.evolve({ error: null, saving: true }).run(Save.make({ change })),
      Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
      Saved: ($, { thread, change }) => {
        const threads = [thread, ...$.model.threads.filter((row) => row.id !== thread.id)];

        const keepFilters =
          !Change.guards.Ask(change) &&
          visibleThreads({ ...$.model, threads: [thread] }).length > 0;

        return $.evolve({
          threads,
          saving: false,
          view: "Inspector",
          selected: thread.id,
          eventIndex: Change.guards.Ask(change) ? null : traceEvents(thread).length - 1,
          asking: false,
          tools: false,
          replying: false,
          error: null,
          filter: keepFilters ? $.model.filter : "All",
          channel: keepFilters ? $.model.channel : null,
          search: keepFilters ? $.model.search : "",
          question: Change.guards.Ask(change) ? "" : $.model.question,
          drafts: Change.guards.Reply(change)
            ? { ...$.model.drafts, [thread.id]: "" }
            : $.model.drafts,
        });
      },
    },
    view: inspectorView,
  })
  .pipe(Component.provide(Layer.mergeAll(Save.layer, Access.layer, Copy.layer)));
