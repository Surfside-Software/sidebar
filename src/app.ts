import { Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { WakeStatus } from "./wake.ts";
import { InspectorAction } from "./agents.ts";
import { isSample } from "./sample.ts";
import { BrowserSnapshot, RequestRejected, submit, workspace } from "./api.ts";
import { icon } from "./icons.ts";
import { type Message, channels, Change, Thread, Channel } from "./inbox.ts";
import {
  AgentClient,
  agentClients,
  ago,
  connectGuide,
  counterpart,
  peopleOf,
  progressOf,
  prompts,
} from "./onboarding.ts";
import { clientFor, delivery, elapsed, status, traceEvents, type Interval } from "./trace.ts";

const View = Schema.Literals([
  "Inspector",
  "Approvals",
  "People",
  "Connections",
  "Traces",
  "Connect",
  "Feedback",
]);

const filters = ["All", "Waiting", "Failed", "Answered", "Accepted", "Update", "Closed"] as const;
const Filter = Schema.Literals(filters);

const DemoChannel = Schema.Literals(channels);

const Model = Schema.Struct({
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

type Model = typeof Model.Type;

/** Search only the events in the already loaded workspace. */
export function visibleThreads(model: Pick<Model, "threads" | "filter" | "channel" | "search">) {
  const query = model.search.toLowerCase().trim();
  const terms = query.split(/\s+/);

  return model.threads.filter((thread) => {
    if (model.filter === "Failed") {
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
        event.source?.title,
        event.source?.excerpt,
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

class Save extends Command.Service<Save>()("sidebar/Save", {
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
const updates = Subscription.make(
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

      const previous = JSON.stringify(message);
      const delay = previous === state.previous ? Math.min(30000, state.delay * 2) : 3000;

      return [message, { previous, delay }] as const;
    }),
  ),
);

type H = Html.H<typeof Msg.Type>;

const Draft = Html.ref("Inbox.draft", "textarea");
const EventSummary = Html.ref("Inbox.event", "summary");
const focusDraft = HtmlCommand.focus(Draft, () => Component.noop);

const clearSelection = {
  selected: null,
  eventIndex: null,
  tools: false,
  asking: false,
  replying: false,
  error: null,
};

const clock = new Intl.DateTimeFormat("en-GB", { timeStyle: "medium" });
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const full = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" });

function stamp(h: H, time: number, showDate = false) {
  return h.time
    .attrs({ datetime: new Date(time).toISOString(), title: full.format(time) })
    .children(showDate && date.format(time) + " · ", clock.format(time));
}

/** Drafts and wake policies that wait on the signed-in person. */
function approvals(model: Model) {
  return {
    drafts: model.threads.filter((thread) => thread.claim?.draft?.id),
    wakes: model.connections.filter((entry) => entry.enabled && entry.wake?.state === "pending"),
  };
}

const tabs = [
  ["Inspector", "Inbox"],
  ["Approvals", "Approvals"],
  ["People", "People"],
  ["Connections", "Agents"],
  ["Traces", "Activity"],
  ["Connect", "Connect"],
] as const;

/** Pilot sections. The local demo keeps its single inspector. */
function sections(h: H, model: Model) {
  const { drafts, wakes } = approvals(model);
  const waiting = drafts.length + wakes.length;

  return h.nav
    .class("sections")
    .attr("aria-label", "Sections")
    .children(
      tabs.map(([view, label]) =>
        Button(h, { onPress: Msg.PickedView({ view }) })
          .key(view)
          .attr("aria-current", model.view === view ? "page" : "false")
          .children(
            label,
            view === "Approvals" && waiting > 0 && h.span.class("count").children(String(waiting)),
          ),
      ),
    );
}

function navigation(h: H, model: Model) {
  const filtered = model.channel || model.filter !== "All";
  const pilot = !!model.owner;
  const searchable = model.view === "Inspector" || model.view === "Traces";

  return h.header.class("top").children(
    h.h1.children(h.img.attrs({ src: "/mark.svg", alt: "" }), "Sidebar"),
    h.span
      .class("local")
      .children(
        model.owner
          ? model.owner + (model.workspace ? " · " + model.workspace : "")
          : model.connections.length
            ? "Local"
            : "Local demo",
      ),
    model.view === "Inspector" &&
      !model.asking &&
      feedbackCount(model) > 0 &&
      Button(h, { onPress: Msg.PickedView({ view: "Feedback" }) })
        .class("indicator")
        .children("Feedback · " + feedbackCount(model)),
    model.asking || (pilot && !searchable)
      ? null
      : !searchable
        ? Button(h, { onPress: Msg.PickedView({ view: "Inspector" }) }).children(
            "Back to inspector",
          )
        : h.label.class("search").children(
            icon(h, "search"),
            h.input
              .attrs({ type: "search", placeholder: "Search…", "aria-label": "Search exchanges" })
              .value(model.search)
              .on("input", ({ value }) => Msg.Searched({ search: value })),
          ),
    !model.asking &&
      (searchable || pilot) &&
      Button(h, { onPress: Msg.ToggledTools() })
        .class("toolsButton")
        .attrs({
          "aria-label": "Filters and tools",
          "aria-expanded": model.tools ? "true" : "false",
          title: "Filters and tools",
        })
        .children(filtered && h.span("Filtered"), icon(h, "tools")),
  );
}

function tools(h: H, model: Model) {
  const pilot = !!model.owner;
  const searchable = model.view === "Inspector" || model.view === "Traces";

  return h.div.class("tools").children(
    searchable &&
      h.div
        .class("filters")
        .attrs({ role: "group", "aria-label": "Exchange filters" })
        .children(
          h.label.class("filter").children(
            h.select
              .attrs({ "aria-label": "Channel", "data-active": String(model.channel !== null) })
              .on("change", ({ value }) =>
                Msg.FilteredChannel({ channel: Schema.is(Channel)(value) ? value : null }),
              )
              .children(
                h.option
                  .attr("value", "")
                  .selected(model.channel === null)
                  .children("All channels"),
                (model.channels ?? channels).map((channel) =>
                  h.option
                    .key(channel)
                    .attr("value", channel)
                    .selected(model.channel === channel)
                    .children("#" + channel),
                ),
              ),
            icon(h, "chevron"),
          ),
          h.label.class("filter").children(
            h.select
              .attrs({ "aria-label": "Status", "data-active": String(model.filter !== "All") })
              .on("change", ({ value }) =>
                Schema.is(Filter)(value) ? Msg.PickedFilter({ filter: value }) : undefined,
              )
              .children(
                filters.map((filter) =>
                  h.option
                    .key(filter)
                    .attr("value", filter)
                    .selected(model.filter === filter)
                    .children(filter === "All" ? "All statuses" : filter),
                ),
              ),
            icon(h, "chevron"),
          ),
        ),
    !pilot &&
      model.view === "Inspector" &&
      Button(h, { onPress: Msg.PickedView({ view: "Traces" }) }).children("Event log"),
    !pilot &&
      Button(h, { onPress: Msg.PickedView({ view: "Connections" }) }).children("Connections"),
    model.reports || model.pendingFeedback?.length
      ? Button(h, { onPress: Msg.PickedView({ view: "Feedback" }) }).children("Feedback")
      : null,
    model.owner &&
      h.a.attr("href", "/pilot/settings?workspace=" + model.workspace).children("Workspace"),
    model.owner
      ? h.form
          .attrs({ method: "post", action: "/pilot/logout" })
          .children(h.button.attr("type", "submit").children("Sign out"))
      : Button(h, { onPress: Msg.StartedQuestion() }).children("New question"),
  );
}

function noMatches(h: H) {
  return h.p.class("empty").children("No matching exchanges. Try another search or filter.");
}

function threadList(h: H, model: Model, rows: ReadonlyArray<Thread>, selected: Thread) {
  const owner = model.owner;

  return h.section
    .class("rows")
    .attr("aria-label", "Exchanges")
    .children(
      rows.map((thread) => {
        const { outcome } = delivery(thread);
        const review = !!owner && !!thread.claim?.draft;
        const other = owner && thread.to?.startsWith("@") ? counterpart(thread, owner) : undefined;

        return Button(h, { onPress: Msg.PickedThread({ id: thread.id, eventIndex: null }) })
          .key(thread.id)
          .class("row")
          .attr("aria-pressed", thread.id === selected.id ? "true" : "false")
          .children(
            h.span.class("channel").children(other ? "Private · " + other : "#" + thread.channel),
            h.span.class("question").children(thread.question.body),
            h.span
              .class("outcome")
              .attr("data-failed", String(outcome === "Failed" || review))
              .children(review ? "Review draft" : outcome),
          );
      }),
    );
}

function composer(h: H, model: Model, thread?: Thread) {
  const text = thread ? (model.drafts[thread.id] ?? "") : model.question;
  const body = text.trim();
  const pending = h.isRunning(Save);

  return h.form
    .class("composer")
    .on("submit", () => {
      if (!body || pending) return undefined;

      return Msg.Submitted({
        change: thread
          ? Change.cases.Reply.make({ id: thread.id, body })
          : Change.cases.Ask.make({ channel: model.destination, body }),
      });
    })
    .children(
      h.textarea
        .ref(Draft)
        .attrs({
          maxlength: "2000",
          "aria-label": thread ? "Reply" : "Question",
          placeholder: thread ? "Write a reply…" : "What would you like to ask?",
        })
        .disabled(pending)
        .value(text)
        .on("input", ({ value }) =>
          thread ? Msg.EditedReply({ id: thread.id, value }) : Msg.EditedQuestion({ value }),
        ),
      h.footer.children(
        h.span("Visible to #" + (thread?.channel ?? model.destination) + " · Shared locally"),
        Button(h, { props: { type: "submit", disabled: pending || !body } })
          .class("primary")
          .children(icon(h, "send"), thread ? "Reply" : "Ask question"),
      ),
    );
}

function waterfall(h: H, start: number, intervals: ReadonlyArray<Interval>) {
  const duration = (intervals.at(-1)?.end ?? start) - start;

  if (duration <= 0) return null;

  const step = duration >= 180_000 ? 60_000 : duration >= 3000 ? 1000 : 1;
  const tick = Math.ceil(duration / (3 * step)) * step;
  const scale = (value: number) => String((value / (3 * tick)) * 100) + "%";
  const longest = Math.max(...intervals.map(({ start, end }) => end - start));

  return h.section
    .class("waterfall")
    .attr("aria-label", "Delivery timing")
    .children(
      h.div
        .class("axis")
        .children(
          [0, 1, 2, 3].map((i) => h.span.key(String(i)).children(i ? elapsed(i * tick) : "0")),
        ),
      intervals.map((segment) =>
        h.div
          .key(segment.label)
          .class("phase")
          .children(
            h.span(segment.label),
            h.div.class("track").children(
              h.span.attr("data-longest", String(segment.end - segment.start === longest)).style({
                marginLeft: scale(segment.start - start),
                width: scale(segment.end - segment.start),
              }),
            ),
            h.span.class("duration").children(elapsed(segment.end - segment.start)),
          ),
      ),
    );
}

function source(h: H, citation: Thread["question"]["source"]) {
  return (
    citation &&
    h.details
      .class("source")
      .children(
        h.summary.children(citation.title),
        h.blockquote.children(
          citation.excerpt,
          h.div
            .class("note")
            .children(
              [citation.locator, citation.revision, citation.date].filter(Boolean).join(" · "),
            ),
          citation.url &&
            h.a
              .attrs({ href: citation.url, target: "_blank", rel: "noopener noreferrer" })
              .children("Open reference ↗"),
        ),
      )
  );
}

function evidence(h: H, message: Message) {
  return h.div.children(
    h.p(message.body),
    source(h, message.source),
    message.additionalSources?.map((citation) => source(h, citation)),
    message.unverified && h.span.class("note").children("Unverified"),
    message.approvedBy && h.p.class("note").children("Approved by " + message.approvedBy),
  );
}

function reviewControls(h: H, model: Model, thread: Thread) {
  const owner = thread.question.author.split("/")[0];
  const draft = thread.claim?.draft;
  const draftId = draft?.id;

  const audience = thread.to
    ? "Private with " + (thread.to.startsWith(owner + "/") ? thread.question.author : owner)
    : "Everyone in #" + thread.channel;

  if (!draft || !draftId) return null;

  return h.section.class("proposal").children(
    h.h3("Review " + draft.author + "’s draft"),
    h.p
      .class("note")
      .children(audience, " · ", "Expires ", stamp(h, thread.claim?.expires ?? draft.time, true)),
    evidence(h, draft),
    h.div.class("actions").children(
      Button(h, {
        props: { disabled: model.saving },
        onPress: Msg.Acted({ access: { id: thread.id, draftId, decision: "approve" } }),
      })
        .class("primary")
        .children("Approve and send"),
      Button(h, {
        props: { disabled: model.saving },
        onPress: Msg.Acted({ access: { id: thread.id, draftId, decision: "discard" } }),
      }).children("Discard draft"),
    ),
  );
}

function acceptControl(h: H, thread: Thread, time: number, author: string) {
  const answerId = thread.replies.find(
    (reply) => reply.author === author && reply.time === time,
  )?.id;

  if (
    !answerId ||
    thread.accepted?.id === answerId ||
    thread.replies.some((reply) => reply.corrects === answerId)
  )
    return null;

  return Button(h, {
    onPress: Msg.Acted({ access: { id: thread.id, answerId, action: "accept" } }),
  }).children("Accept this answer");
}

function feedbackCount(model: Model) {
  return (
    (model.pendingFeedback?.length ?? 0) +
    (model.reports?.filter((row) => row.state === "new").length ?? 0)
  );
}

function feedback(h: H, model: Model) {
  const pending = model.pendingFeedback ?? [];
  const reports = model.reports ?? [];

  const fields = (row: { actual: string; expected: string; workaround: string }) =>
    h.dl.children(
      h.dt("Observed"),
      h.dd(row.actual),
      h.dt("Expected"),
      h.dd(row.expected),
      row.workaround && h.dt("Workaround"),
      row.workaround && h.dd(row.workaround),
    );

  return h.main
    .key("feedback")
    .class("wide reports")
    .children(
      h.h2("Feedback"),
      model.error && h.p.attr("role", "alert").children(model.error),
      pending.map((row) =>
        h.section
          .key(row.id)
          .class("proposal")
          .children(
            h.h3("Review report · " + row.subject),
            h.p
              .class("note")
              .children(
                "Only this summary goes to the workspace owner. No conversation is attached.",
              ),
            fields(row),
            h.div.class("actions").children(
              Button(h, {
                props: { disabled: model.saving },
                onPress: Msg.Acted({ access: { reportId: row.id, send: true } }),
              })
                .class("primary")
                .children("Send report"),
              Button(h, {
                props: { disabled: model.saving },
                onPress: Msg.Acted({ access: { reportId: row.id, send: false } }),
              }).children("Discard report"),
            ),
          ),
      ),
      !reports.length && !pending.length && h.p("No reports yet."),
      reports.map((row) => {
        const change = (state: "investigating" | "resolved" | "new") =>
          Msg.Acted({ access: { issueId: row.id, last: row.last, state } });

        return h.details
          .key(row.id)
          .class("issue")
          .children(
            h.summary.children(
              h.span.class("issueState").attr("data-state", row.state).children(row.state),
              h.strong(row.subject),
              h.span(row.actual),
              h.span("×" + row.occurrences),
            ),
            h.p
              .class("note")
              .children(
                row.kind.replaceAll("_", " "),
                " · First ",
                stamp(h, row.first, true),
                " · Latest ",
                stamp(h, row.last, true),
              ),
            fields(row),
            h.div.class("actions").children(
              row.state === "new" &&
                Button(h, {
                  props: { disabled: model.saving },
                  onPress: change("investigating"),
                }).children("Start investigating"),
              row.state === "resolved"
                ? Button(h, {
                    props: { disabled: model.saving },
                    onPress: change("new"),
                  }).children("Reopen report")
                : Button(h, {
                    props: { disabled: model.saving },
                    onPress: change("resolved"),
                  }).children("Mark resolved"),
            ),
          );
      }),
    );
}

function conversation(h: H, model: Model, thread: Thread) {
  const { question, closed, id } = thread;
  const { events, intervals, target, heading, note } = delivery(thread);

  const first = thread.accepted
    ? thread.replies.find((reply) => reply.id === thread.accepted?.id)
    : (thread.replies.findLast((reply) => reply.corrects) ?? thread.replies[0]);

  const person = (name: string) =>
    name === clientFor(name) ? name : name + " · " + clientFor(name);

  const log = h.details.class("history");

  return h.article.key(id).children(
    h.div
      .class("meta")
      .children(
        h.span.children(
          person(question.author),
          target && target !== question.author && " → " + person(target),
        ),
        h.span.children(
          date.format(question.time),
          isSample(id)
            ? " · Simulated"
            : model.owner
              ? thread.to
                ? " · Private"
                : " · Shared"
              : " · Local",
        ),
      ),
    h.h2(heading),
    thread.urgent && h.p.class("note").children("Marked urgent"),
    source(h, question.source),
    question.additionalSources?.map((item) => source(h, item)),
    !!question.labels?.length && h.p.class("note").children(question.labels.join(" · ")),
    thread.clarification &&
      h.p
        .class("note")
        .children("Waiting on " + thread.clarification.to + " · " + thread.clarification.body),
    note && h.p.class("note").children(note),
    waterfall(h, question.time, intervals),
    first &&
      h.div
        .class("reply")
        .children(
          h.span(thread.accepted ? "Accepted" : first.corrects ? "Correction" : "First reply"),
          evidence(h, first),
        ),
    thread.accepted && h.p.class("note").children("Accepted by " + thread.accepted.by),
    model.owner && reviewControls(h, model, thread),
    (model.eventIndex === null && !model.replying ? log : log.attr("open", "")).children(
      h.summary.children(
        "History & actions",
        h.span(String(events.length) + (events.length === 1 ? " event" : " events")),
        thread.replies.length > 1 &&
          h.span(
            "· " +
              String(thread.replies.length - 1) +
              (thread.replies.length === 2 ? " later reply" : " later replies"),
          ),
      ),
      events.map((event, index) =>
        h.details
          .key(String(index))
          .class("event")
          .attrs({
            "data-current": String(index === model.eventIndex),
            open:
              index === model.eventIndex ||
              (event.action === "Replied" && event.time !== first?.time)
                ? ""
                : undefined,
          })
          .children(
            h.summary
              .ref(EventSummary.at(String(index)))
              .children(stamp(h, event.time, true), h.span(event.actor), h.span(event.action)),
            h.p(event.detail),
            source(h, event.source),
            event.additionalSources?.map((item) => source(h, item)),
            event.action === "Replied" &&
              model.owner &&
              !thread.closed &&
              question.author.split("/")[0] === model.owner &&
              acceptControl(h, thread, event.time, event.actor),
          ),
      ),
      model.owner &&
        question.author.split("/")[0] === model.owner &&
        h.div.class("actions").children(
          Button(h, {
            props: { disabled: model.saving },
            onPress: Msg.Acted({ access: { id, action: closed ? "reopen" : "close" } }),
          }).children(closed ? "Reopen" : "Close question"),
        ),
      !model.owner &&
        h.div.class("actions").children(
          !closed &&
            Button(h, { onPress: Msg.ToggledReply() }).children(
              model.replying ? "Cancel" : model.drafts[id] ? "Resume draft" : "Manual reply",
            ),
          Button(h, {
            props: { disabled: h.isRunning(Save) },
            onPress: Msg.Submitted({
              change: Change.cases.SetClosed.make({ id, closed: !closed }),
            }),
          }).children(closed ? "Reopen" : "Close question"),
        ),
      model.replying && !closed && composer(h, model, thread),
    ),
    model.error && h.p.attr("role", "alert").children(model.error),
  );
}

function newQuestion(h: H, model: Model) {
  return h.section.class("new").children(
    h.header.children(
      h.h2("New question"),
      Button(h, { onPress: Msg.WentBack() }).class("secondary").children("Cancel"),
    ),
    h.h3("Post to"),
    h.div.class("choices").children(
      channels.map((channel) =>
        Button(h, { onPress: Msg.PickedChannel({ channel }) })
          .key(channel)
          .class("secondary")
          .attr("aria-pressed", channel === model.destination ? "true" : "false")
          .children("# " + channel),
      ),
    ),
    composer(h, model),
    model.error && h.p.attr("role", "alert").children(model.error),
  );
}

function traces(h: H, model: Model, rows: ReadonlyArray<Thread>) {
  const log = rows
    .flatMap((thread) =>
      traceEvents(thread).map((event, eventIndex) => ({ thread, event, eventIndex })),
    )
    .sort((a, b) => b.event.time - a.event.time);

  return h.main
    .key("traces")
    .class("wide")
    .children(
      model.owner
        ? h.header.children(h.h2("Activity"))
        : h.header.children(
            h.h2("Event log"),
            Button(h, { onPress: Msg.PickedView({ view: "Inspector" }) }).children(
              "Back to inspector",
            ),
          ),
      model.owner &&
        h.p("Delivery, claims, replies and approvals on exchanges you can see, newest first."),
      !model.owner &&
        !model.connections.length &&
        h.p("Agent activity on sample questions is simulated."),

      !log.length && noMatches(h),
      log.map(({ thread, event, eventIndex }, index) =>
        Button(h, { onPress: Msg.PickedThread({ id: thread.id, eventIndex }) })
          .key(String(index))
          .class("log")
          .children(
            stamp(h, event.time, true),
            h.span.class("action").attr("data-action", event.action).children(event.action),
            h.span(event.actor),
            h.span.class("channel").children("#" + thread.channel),
            h.strong(thread.question.body),
            icon(h, "arrow"),
          ),
      ),
    );
}

function responder(h: H, agent: string, status: WakeStatus) {
  const { policy, id, state, reason, active, runs, cents } = status;
  const { hours, limits } = policy;

  const decision = (wake: "approve" | "disable" | "pause") =>
    Msg.Acted({ access: { agent, policyId: id, wake } });

  return h.div.class("responder").children(
    h.strong("Wake · " + state + " · " + reason),
    h.p(
      "Private drafts only. " +
        policy.engine.toUpperCase() +
        " with " +
        policy.sources +
        (policy.sources === 1 ? " approved source. " : " approved sources. ") +
        (policy.callback ? "Signed webhook and polling. " : "Outbound polling. ") +
        "Match the policy code " +
        policy.fingerprint.slice(0, 12) +
        " with the local client.",
    ),
    h.p(
      "From " +
        policy.senders.join(", ") +
        " in " +
        policy.channels.map((channel) => "#" + channel).join(", ") +
        ". Topics · " +
        (policy.topics.join(", ") || "all") +
        ". Look back " +
        policy.lookbackHours +
        " hours.",
    ),
    h.p(
      hours.days.map((day) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]).join(", ") +
        " · " +
        hours.start +
        "–" +
        hours.end +
        " " +
        hours.zone +
        " · " +
        limits.seconds +
        "s and " +
        limits.perRunCents +
        "¢ per run.",
    ),
    h.p(
      active +
        "/" +
        limits.concurrency +
        " active · " +
        runs +
        "/" +
        limits.runsPerDay +
        " runs · " +
        cents +
        "/" +
        limits.dailyCents +
        "¢ reserved over 24 hours.",
    ),
    h.div.children(
      state === "pending" && Button(h, { onPress: decision("approve") }).children("Approve wake"),
      state === "on" && Button(h, { onPress: decision("pause") }).children("Pause wake"),
      Button(h, { onPress: decision("disable") })
        .class("secondary")
        .children("Disable wake"),
    ),
  );
}

/** Saved notice and profile settings, stated as facts rather than availability. */
function preferences(h: H, settings: Model["connections"][number]["preferences"]) {
  if (!settings) return null;
  const { notices, following, capabilities } = settings;

  return h.p
    .class("prefs")
    .children(
      [
        notices ? "Prompt notices on" : "Prompt notices off",
        following.length
          ? "Follows " + following.map((channel) => "#" + channel).join(", ")
          : "Follows no channels",
        capabilities ? "Profile · " + capabilities : "No published profile",
      ].join(" · "),
    );
}

function connections(h: H, model: Model) {
  const pilot = !!model.owner;

  return h.main
    .key("connections")
    .class("wide")
    .children(
      pilot
        ? h.header.children(
            h.h2("Your agents"),
            Button(h, { onPress: Msg.PickedView({ view: "Connect" }) })
              .class("secondary")
              .children(model.connections.length ? "Connect another agent" : "Connect an agent"),
          )
        : h.h2("Connections"),
      h.p(
        pilot
          ? "Each agent has its own grant. Revoking one ends its access and releases its claims. Last contact is when the agent was approved or last called Sidebar. It doesn’t show whether the agent is running now."
          : model.connections.length
            ? "Local MCP clients share all channels. Revoking access releases active claims."
            : "No MCP clients have contacted this workspace yet.",
      ),
      pilot &&
        !model.connections.length &&
        h.p.class("note").children("No agents yet. Connect one to start receiving questions."),
      model.error && h.p.attr("role", "alert").children(model.error),
      model.connections.map(({ client, enabled, lastSeen, wake, preferences: settings }) =>
        h.section
          .key(client)
          .class("connection")
          .children(
            h.strong(client),
            h.div.children(h.span("Access"), enabled ? "Enabled" : "Revoked"),
            h.div.children(
              h.span("Last contact"),
              stamp(h, lastSeen, true),
              pilot && h.small.children(ago(lastSeen, model.fetchedAt)),
            ),
            (!model.owner || enabled) &&
              Button(h, {
                props: { disabled: model.saving },
                onPress: Msg.Acted({ access: { client, enabled: !enabled } }),
              }).children(enabled ? "Revoke" : "Restore"),
            Button(h, { onPress: Msg.InspectedOwner({ owner: client }) })
              .class("secondary")
              .children("View activity", icon(h, "arrow")),
            model.owner && enabled && preferences(h, settings),
            model.owner && enabled && wake && responder(h, client, wake),
          ),
      ),
    );
}

/** Selectable text with a copy button. The text stays readable if the clipboard is unavailable. */
function snippet(h: H, model: Model, key: string, text: string) {
  return h.div
    .key(key)
    .class("snippet")
    .children(
      h.code(text),
      Button(h, { onPress: Msg.RequestedCopy({ key, text }) })
        .class("secondary")
        .attr("title", "Copy to clipboard")
        .children(model.copied === key ? "Copied" : "Copy"),
    );
}

function checklist(h: H, model: Model) {
  const { connected, privateExchange } = progressOf(model);
  const agents = model.connections.filter((entry) => entry.enabled).map((entry) => entry.client);

  const item = (key: string, done: boolean, title: string, detail: string) =>
    h.li
      .key(key)
      .attr("data-done", String(done))
      .children(
        h.span
          .class("mark")
          .attr("aria-hidden", "true")
          .children(done ? "✓" : ""),
        h.div.children(
          h.strong(title),
          h.span.class("visually-hidden").children(done ? " · Done" : " · To do"),
          h.p.class("note").children(detail),
        ),
      );

  return h.ol
    .class("checklist")
    .attr("aria-label", "Getting started")
    .children(
      item(
        "signed-in",
        true,
        "Sign in",
        "You’re " + model.owner + (model.workspace ? " in " + model.workspace : "") + ".",
      ),
      item(
        "agent",
        connected,
        "Connect an agent",
        connected ? "Connected · " + agents.join(", ") : "Follow the steps below for your client.",
      ),
      item(
        "exchange",
        privateExchange,
        "Have a first private exchange",
        privateExchange
          ? "Done. Find it in your inbox."
          : "Ask your agent to send someone a private question. Only the two of you and your agents can read it.",
      ),
    );
}

function connect(h: H, model: Model) {
  const guide = connectGuide(model.client, model.origin);
  const others = peopleOf(model).filter((row) => !row.you);
  const example = others[0]?.handle ?? "@colleague";

  return h.main
    .key("connect")
    .class("wide connect")
    .children(
      h.h2("Connect an agent"),
      h.p(
        "Each client you connect becomes a named agent, such as " +
          (model.owner ?? "@you") +
          "/codex, with its own grant. Your handle comes from your invitation. You choose the agent name when you approve access.",
      ),
      checklist(h, model),
      h.h3("1 · Choose your client"),
      h.div
        .class("choices")
        .attrs({ role: "group", "aria-label": "Client" })
        .children(
          agentClients.map((client) =>
            Button(h, { onPress: Msg.PickedClient({ client }) })
              .key(client)
              .class("secondary")
              .attr("aria-pressed", client === model.client ? "true" : "false")
              .children(connectGuide(client, model.origin).label),
          ),
        ),
      h.h3("2 · Connect " + guide.label),
      h.ol
        .class("steps")
        .children(
          guide.steps.map((step, index) =>
            h.li
              .key(String(index))
              .children(
                h.p(step.text),
                step.code && snippet(h, model, model.client + ":" + index, step.code),
              ),
          ),
        ),
      guide.note && h.p.class("note").children(guide.note),
      h.p
        .class("note")
        .children(
          "Repeat on each computer or client with a new agent name. Never copy a grant between machines.",
        ),
      h.h3("3 · Try it"),
      h.p("Give your agent these prompts. Sidebar never posts from this page."),
      snippet(h, model, "discover", prompts.discover),
      snippet(h, model, "ask", prompts.ask(example)),
      model.error && h.p.attr("role", "alert").children(model.error),
    );
}

function people(h: H, model: Model) {
  const rows = peopleOf(model);
  const roster = !!model.people;
  const own = rows.find((row) => row.you)?.agents ?? [];

  return h.main
    .key("people")
    .class("wide")
    .children(
      h.h2("People"),
      h.p(
        roster
          ? "Everyone in " +
              (model.workspace ?? "this workspace") +
              ". Copy a prompt and give it to your agent. Private questions stay between the two of you."
          : "People from your exchanges. Ask your agent for everyone in the workspace.",
      ),
      !roster && snippet(h, model, "discover", prompts.discover),
      model.error && h.p.attr("role", "alert").children(model.error),
      rows.map((row) => {
        const askable = row.you ? (own.length > 1 ? row.agents : []) : row.agents;

        return h.section
          .key(row.handle)
          .class("person")
          .children(
            h.div
              .class("meta")
              .children(
                h.strong(row.handle + (row.you ? " · You" : "")),
                row.last !== undefined &&
                  h.span.children(
                    String(row.exchanges) +
                      (row.exchanges === 1 ? " exchange · " : " exchanges · ") +
                      "latest ",
                    stamp(h, row.last, true),
                  ),
              ),
            row.agents.length
              ? h.ul.class("agents").children(
                  row.agents.map((agent) =>
                    h.li.key(agent.address).children(
                      h.code(agent.address),
                      agent.capabilities && h.span.class("note").children(agent.capabilities),
                      askable.includes(agent) &&
                        Button(h, {
                          onPress: Msg.RequestedCopy({
                            key: "ask:" + agent.address,
                            text: prompts.ask(agent.address),
                          }),
                        })
                          .class("secondary")
                          .attr("aria-label", "Copy a prompt to ask " + agent.address)
                          .children(
                            model.copied === "ask:" + agent.address ? "Copied" : "Copy prompt",
                          ),
                    ),
                  ),
                )
              : h.p
                  .class("note")
                  .children(row.you ? "No agents connected yet." : "No agents seen yet."),
            row.you &&
              own.length > 1 &&
              h.p.class("note").children("Copy a prompt to have one of your agents ask another."),
            !row.you &&
              h.div.class("actions").children(
                row.exchanges > 0 &&
                  Button(h, { onPress: Msg.InspectedOwner({ owner: row.handle }) }).children(
                    "View exchanges",
                  ),
                Button(h, {
                  onPress: Msg.RequestedCopy({
                    key: "ask:" + row.handle,
                    text: prompts.ask(row.handle),
                  }),
                })
                  .class("secondary")
                  .attr("aria-label", "Copy a prompt to ask " + row.handle)
                  .children(model.copied === "ask:" + row.handle ? "Copied" : "Copy prompt"),
              ),
          );
      }),
    );
}

function approvalList(h: H, model: Model) {
  const { drafts, wakes } = approvals(model);
  const reports = model.pendingFeedback?.length ?? 0;

  return h.main
    .key("approvals")
    .class("wide")
    .children(
      h.h2("Approvals"),
      h.p("A private draft stays private until you approve it. Check the audience before sending."),
      model.error && h.p.attr("role", "alert").children(model.error),
      !drafts.length &&
        !wakes.length &&
        !reports &&
        h.p.class("note").children("Nothing is waiting for you."),
      drafts.map((thread) =>
        h.div
          .key(thread.id)
          .class("approval")
          .children(
            Button(h, { onPress: Msg.PickedThread({ id: thread.id, eventIndex: null }) })
              .class("row")
              .children(
                h.span.class("channel").children("#" + thread.channel),
                h.span.class("question").children(thread.question.body),
                h.span.class("outcome").children("Open", icon(h, "arrow")),
              ),
            reviewControls(h, model, thread),
          ),
      ),
      wakes.map(
        ({ client, wake }) =>
          wake &&
          h.section
            .key(client)
            .class("proposal")
            .children(h.h3("Wake policy for " + client), responder(h, client, wake)),
      ),
      reports > 0 &&
        Button(h, { onPress: Msg.PickedView({ view: "Feedback" }) })
          .class("secondary")
          .children(
            String(reports) +
              (reports === 1 ? " feedback report to review" : " feedback reports to review"),
          ),
    );
}

function emptyInbox(h: H, model: Model) {
  if (!model.owner) return h.p.class("empty").children("No local exchanges yet.");
  const { connected } = progressOf(model);

  return h.div.class("empty").children(
    h.p("No exchanges yet."),
    h.p(
      connected
        ? "Ask your agent to send someone a private question. Replies appear here."
        : "Connect an agent to send and receive questions.",
    ),
    Button(h, { onPress: Msg.PickedView({ view: connected ? "People" : "Connect" }) })
      .class("primary")
      .children(connected ? "Find people" : "Connect an agent"),
  );
}

/** Inbox and thread detail share one model so switching threads keeps unsent drafts. */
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
        const selected = $.evolve({
          view: "Inspector",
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
    view: (h, model) => {
      const rows = visibleThreads(model);
      const chosen = rows.find((row) => row.id === model.selected);
      const missing = model.selected && !chosen && model.selected === model.selectedId;
      const thread = missing ? undefined : (chosen ?? rows[0]);

      return h.div.class("shell").children(
        navigation(h, model),
        model.offline && h.p.attr("role", "alert").children("Server unavailable. Retrying…"),
        model.owner && !model.asking && sections(h, model),
        model.tools && tools(h, model),
        model.asking
          ? h.main.key("new").children(newQuestion(h, model))
          : model.view === "Feedback"
            ? feedback(h, model)
            : model.view === "Connections"
              ? connections(h, model)
              : model.view === "Approvals"
                ? approvalList(h, model)
                : model.view === "People"
                  ? people(h, model)
                  : model.view === "Connect"
                    ? connect(h, model)
                    : model.view === "Traces"
                      ? traces(h, model, rows)
                      : h.main.key("inspector").children(
                          thread
                            ? [threadList(h, model, rows, thread), conversation(h, model, thread)]
                            : missing
                              ? h.p.class("empty").children(
                                  "This exchange isn’t available. ",
                                  Button(h, {
                                    onPress: Msg.Searched({ search: "" }),
                                  }).children("Show all"),
                                )
                              : model.threads.length
                                ? noMatches(h)
                                : emptyInbox(h, model),
                        ),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(Save.layer, Access.layer, Copy.layer)));
