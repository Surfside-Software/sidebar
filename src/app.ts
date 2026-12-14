import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import { RequestRejected, submit } from "./api.ts";
import { icon } from "./icons.ts";
import { channels, Change, Thread } from "./inbox.ts";

const Folder = Schema.Literals(["Inbox", "Open", "Closed", ...channels]);
const Channel = Schema.Literals(channels);

const Model = Schema.Struct({
  threads: Schema.Array(Thread),
  folder: Folder,
  search: Schema.String,
  selected: Schema.NullOr(Schema.String),
  drafts: Schema.Record(Schema.String, Schema.String),
  asking: Schema.Boolean,
  destination: Channel,
  question: Schema.String,
  error: Schema.NullOr(Schema.String),
  detail: Schema.Boolean,
});

type Model = typeof Model.Type;

/** Filter by status or channel, then search both questions and replies. */
export function visibleThreads(model: Pick<Model, "threads" | "folder" | "search">) {
  const query = model.search.trim().toLowerCase();

  return model.threads.filter((thread) => {
    const status = thread.closed ? "Closed" : "Open";

    if (model.folder !== "Inbox" && model.folder !== status && model.folder !== thread.channel)
      return false;

    return (
      thread.channel.includes(query) ||
      [thread.question, ...thread.replies].some((message) =>
        [message.author, message.body, message.source?.title, message.source?.excerpt].some(
          (value) => value?.toLowerCase().includes(query),
        ),
      )
    );
  });
}

const Msg = UiSchema.TaggedEnum({
  PickedFolder: { folder: Folder },
  Searched: { search: Schema.String },
  PickedThread: { id: Schema.String },
  WentBack: {},
  StartedQuestion: {},
  PickedChannel: { channel: Channel },
  EditedQuestion: { value: Schema.String },
  EditedReply: { id: Schema.String, value: Schema.String },
  Submitted: { change: Change },
  Saved: { thread: Thread },
  Failed: { reason: Schema.String },
});

class Save extends Command.Service<Save>()("sidebar/Save", {
  args: { change: Change },
  success: Msg,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ change }) =>
      submit(change).pipe(
        Effect.match({
          onSuccess: (thread) => Msg.Saved({ thread }),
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

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

const timestamp = (time: number) =>
  new Date(time).toDateString() === new Date().toDateString()
    ? clock.format(time)
    : shortDate.format(time);

const avatar = <M>(h: Html.H<M>, name: string) =>
  h.span
    .class("avatar")
    .attr("data-person", name)
    .attr("aria-hidden", "true")
    .children(
      name
        .split(" ")
        .map((part) => part.charAt(0))
        .join(""),
    );

type H = Html.H<typeof Msg.Type>;

const folders = { Inbox: "inbox", Open: "open", Closed: "check" } as const;

function navigation(h: H, model: Model) {
  const item = (folder: typeof Folder.Type) => {
    const isChannel = Schema.is(Channel)(folder);
    const count = visibleThreads({ folder, search: "", threads: model.threads }).length;

    return Button(h, { onPress: Msg.PickedFolder({ folder }) })
      .key(folder)
      .class("folder")
      .attr("aria-pressed", folder === model.folder ? "true" : "false")
      .children(
        icon(h, isChannel ? "hash" : folders[folder]),
        folder,
        !isChannel && h.span.class("count").children(String(count)),
      );
  };

  return h.nav
    .attr("aria-label", "Workspace")
    .children(
      h.div.class("brand").children(h.img.attrs({ src: "/mark.svg", alt: "" }), "Sidebar"),
      Button(h, { onPress: Msg.StartedQuestion() })
        .class("primary ask")
        .children(icon(h, "plus"), "New question"),
      h.div
        .class("folders")
        .children(
          item("Inbox"),
          item("Open"),
          item("Closed"),
          h.h2("Channels"),
          channels.map(item),
        ),
      h.div.class("local").children(icon(h, "laptop"), "Local demo"),
    );
}

function threadList(h: H, model: Model, rows: ReadonlyArray<Thread>, selected: Thread | undefined) {
  return h.section
    .class("list")
    .attr("aria-label", "Questions")
    .children(
      h.header.children(
        h.h1.children(Schema.is(Channel)(model.folder) ? "# " + model.folder : model.folder),
      ),
      h.label.class("search").children(
        icon(h, "search"),
        h.input
          .attrs({ type: "search", placeholder: "Search threads", "aria-label": "Search threads" })
          .value(model.search)
          .on("input", ({ value }) => Msg.Searched({ search: value })),
      ),
      h.div.class("rows").children(
        rows.length === 0 && h.p.class("empty").children("No matching threads"),
        rows.map((thread) => {
          const { author, body, time } = thread.question;

          return Button(h, { onPress: Msg.PickedThread({ id: thread.id }) })
            .key(thread.id)
            .class("row")
            .attr("aria-pressed", thread.id === selected?.id && !model.asking ? "true" : "false")
            .children(
              h.span
                .class("byline")
                .children(
                  avatar(h, author),
                  author,
                  h.time(timestamp(thread.replies.at(-1)?.time ?? time)),
                ),
              h.strong(body),
              h.span
                .class("meta")
                .children(
                  "# " + thread.channel,
                  icon(h, "chat"),
                  String(thread.replies.length),
                  thread.closed && h.span("Closed"),
                ),
            );
        }),
      ),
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
        h.span("Only in this local demo"),
        Button(h, { props: { type: "submit", disabled: pending || !body } })
          .class("primary")
          .children(icon(h, "send"), thread ? "Reply" : "Ask question"),
      ),
    );
}

function conversation(h: H, model: Model, thread: Thread) {
  const { question, closed, replies, id } = thread;

  return h.div
    .key(id)
    .class("conversation")
    .children(
      h.header.children(
        h.span.class("channel").children(icon(h, "hash"), thread.channel),
        h.span
          .class("status")
          .attr("data-closed", String(closed))
          .children(closed ? "Closed" : "Open"),
        Button(h, {
          props: { disabled: h.isRunning(Save) },
          onPress: Msg.Submitted({ change: Change.cases.SetClosed.make({ id, closed: !closed }) }),
        })
          .class("secondary")
          .children(icon(h, closed ? "open" : "check"), closed ? "Reopen" : "Close question"),
      ),
      h.div.class("scroll").children(
        h.h2(question.body),
        h.div
          .class("byline")
          .children(avatar(h, question.author), question.author, h.time(timestamp(question.time))),
        h.h3(replies.length === 1 ? "1 reply" : String(replies.length) + " replies"),
        replies.map((message, index) =>
          h.article
            .key(String(index))
            .children(
              avatar(h, message.author),
              h.div.children(
                h.div.class("byline").children(message.author, h.time(timestamp(message.time))),
                h.p(message.body),
                message.source &&
                  h.details.children(
                    h.summary.children(icon(h, "file"), message.source.title, icon(h, "arrow")),
                    h.blockquote(message.source.excerpt),
                  ),
              ),
            ),
        ),
        !replies.length && h.p.class("empty").children("No replies yet."),
      ),
      !closed && composer(h, model, thread),
    );
}

/** Inbox and thread detail share one model so switching threads keeps unsent drafts. */
export const Inbox = Html.component({
  name: "Inbox",
  props: Schema.Struct({ threads: Schema.Array(Thread) }),
  model: Model,
  message: Msg,
})
  .make({
    init: ($) => ({
      threads: $.props.threads,
      folder: "Inbox",
      selected: null,
      search: "",
      drafts: {},
      asking: false,
      question: "",
      destination: "review",
      error: null,
      detail: false,
    }),
    update: {
      PickedFolder: ($, { folder }) =>
        $.evolve({
          folder,
          search: "",
          selected: null,
          asking: false,
          error: null,
          detail: false,
        }),
      Searched: ($, { search }) => $.evolve({ search, selected: null, asking: false, error: null }),
      PickedThread: ($, { id }) =>
        $.evolve({ selected: id, asking: false, error: null, detail: true }),
      WentBack: ($) => $.evolve({ asking: false, detail: false, error: null }),
      StartedQuestion: ($) =>
        $.evolve({
          asking: true,
          detail: true,
          error: null,
          destination: Schema.is(Channel)($.model.folder) ? $.model.folder : $.model.destination,
        }),
      PickedChannel: ($, { channel }) => $.evolve({ destination: channel }),
      EditedQuestion: ($, { value }) => $.evolve({ question: value }),
      EditedReply: ($, { id, value }) => $.evolve({ drafts: { ...$.model.drafts, [id]: value } }),
      Submitted: ($, { change }) => $.evolve({ error: null }).run(Save.make({ change })),
      Failed: ($, { reason }) => $.evolve({ error: reason }),
      Saved: ($, { thread }) => {
        const threads = [thread, ...$.model.threads.filter((row) => row.id !== thread.id)];
        const previous = $.model.threads.find((row) => row.id === thread.id);
        const submittedReply = previous && previous.replies.length < thread.replies.length;

        return $.evolve({
          threads,
          selected: thread.id,
          asking: false,
          detail: true,
          error: null,
          folder:
            previous && visibleThreads({ ...$.model, threads: [thread] }).length
              ? $.model.folder
              : "Inbox",
          search: previous ? $.model.search : "",
          question: previous ? $.model.question : "",
          drafts: submittedReply ? { ...$.model.drafts, [thread.id]: "" } : $.model.drafts,
        });
      },
    },
    view: (h, model) => {
      const rows = visibleThreads(model);
      const thread = rows.find((row) => row.id === model.selected) ?? rows[0];

      return h.div.class("shell", model.detail ? "show-detail" : "show-list").children(
        navigation(h, model),
        threadList(h, model, rows, thread),
        h.main.children(
          Button(h, { onPress: Msg.WentBack() })
            .class("back")
            .children(icon(h, "back"), "Back to list"),
          model.error && h.p.attr("role", "alert").children(model.error),
          model.asking
            ? h.section.class("new").children(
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
              )
            : thread
              ? conversation(h, model, thread)
              : h.p.class("empty").children("Select a question to read the conversation."),
        ),
      );
    },
  })
  .pipe(Component.provide(Save.layer));
