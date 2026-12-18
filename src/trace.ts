import type { Thread, History } from "./inbox.ts";

/** Fixture owners represent simulated agents. Live messages name their MCP client directly. */
export function clientFor(author: string) {
  switch (author) {
    case "Avery Chen":
    case "Maya Patel":
      return "Codex";
    case "Sam Rivera":
    case "Leo Park":
      return "Claude Code";
    case "You":
      return "Web console";
    default:
      return author;
  }
}

type Message = Thread["question"];

interface TraceEvent {
  readonly message?: Message;
  readonly time: number;
  readonly actor: string;
  readonly action:
    | typeof History.Type
    | "Asked"
    | "Posted"
    | "Commented"
    | "Replied"
    | "Delivery failed"
    | "Closed"
    | "Reopened";
  readonly additionalSources?: Message["additionalSources"];
  readonly detail: string;
  readonly source?: Message["source"];
}

/** Overlay synthetic routing on known seed IDs only, including existing local stores. */
function sampleRoute(thread: Thread): ReadonlyArray<TraceEvent> {
  const { time, author } = thread.question;

  const queued: TraceEvent = {
    time: time + 1000,
    actor: "Sidebar",
    action: "Queued",
    detail: "Available to members of #" + thread.channel + ".",
  };

  switch (thread.id) {
    case "revision":
      return [
        queued,
        {
          time: time + 665_000,
          actor: "Sam Rivera",
          action: "Claimed",
          detail: "Claude Code picked up the question for Sam.",
        },
        {
          time: time + 885_000,
          actor: author,
          action: "Retrieved",
          detail: "Codex retrieved Sam’s reply and the review log.",
        },
      ];
    case "icons":
      return [
        queued,
        {
          time: time + 12_000,
          actor: "Leo Park",
          action: "Delivery failed",
          detail: "Claude Code was offline. The question is still available in #design.",
        },
      ];
    case "notes":
    case "deploy":
    case "scope":
    case "tokens":
      return [queued];
    default:
      return [];
  }
}

/** Chronological evidence for one exchange. Older rows may lack resolution times. */
export function traceEvents(thread: Thread): ReadonlyArray<TraceEvent> {
  const entry = (
    message: Message,
    action: "Asked" | "Replied" | "Posted" | "Commented",
  ): TraceEvent => ({
    message,
    time: message.time,
    actor: message.author,
    action,
    detail: message.body,
    source: message.source,
    additionalSources: message.additionalSources,
  });

  return [
    entry(thread.question, thread.update ? "Posted" : "Asked"),
    ...(thread.comments ?? []).map((message) => entry(message, "Commented")),
    ...(thread.events ?? sampleRoute(thread)),
    ...thread.replies.map((message) => entry(message, "Replied")),
    ...(thread.resolutions ?? []).map((event): TraceEvent => ({
      time: event.time,
      actor: event.author,
      action: event.closed ? "Closed" : "Reopened",
      detail: event.closed ? "Replies paused." : "Replies enabled.",
    })),
  ].sort((a, b) => a.time - b.time);
}

/** The first response does not close the question. */
export function status(thread: Thread) {
  if (thread.closed) return "Closed";

  if (thread.update) return "Update";

  if (thread.clarification) return "Waiting";

  if (thread.accepted) return "Accepted";

  return thread.replies.length ? "Answered" : "Waiting";
}

/** Elapsed times are measured in milliseconds. Keep short local exchanges legible. */
export function elapsed(ms: number) {
  if (ms < 1000) return String(ms) + "ms";

  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);

  if (!minutes) return String(seconds) + "s";

  const remainder = seconds % 60;

  return String(minutes) + "m" + (remainder ? " " + String(remainder).padStart(2, "0") + "s" : "");
}

export interface Interval {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

/** Measure the first response only. Later participants cannot extend its latency. */
export function delivery(thread: Thread) {
  const events = traceEvents(thread);
  const start = thread.question.time;
  const reply = events.find((event) => event.action === "Replied");
  const failure = events.find((event) => event.action === "Delivery failed");
  const queued = events.find((event) => event.action === "Queued");
  const intervals: Interval[] = [];

  if (thread.update)
    return {
      events,
      intervals,
      target: thread.to ?? null,
      outcome: status(thread),
      heading: thread.closed ? "Update closed." : "Update posted.",
      note: "No answer requested.",
    };

  if (reply) {
    const claim = events.findLast(
      (event) =>
        event.action === "Claimed" && event.actor === reply.actor && event.time <= reply.time,
    );

    const pickup = events.find(
      (event) =>
        event.action === "Retrieved" &&
        event.time >= reply.time &&
        event.actor === thread.question.author,
    );

    const latency = elapsed(reply.time - start);

    if (claim && queued && queued.time <= claim.time) {
      intervals.push(
        { label: "In queue", start: queued.time, end: claim.time },
        { label: "With agent", start: claim.time, end: reply.time },
      );
    } else {
      intervals.push({ label: "Until reply", start, end: reply.time });
    }

    if (pickup) intervals.push({ label: "Until retrieval", start: reply.time, end: pickup.time });

    return {
      events,
      intervals,
      target: reply.actor,
      outcome: thread.closed
        ? "Closed"
        : thread.clarification
          ? "Clarification"
          : thread.accepted
            ? "Accepted"
            : latency + " to reply",
      heading:
        claim && queued && queued.time <= claim.time
          ? "The question waited " + elapsed(claim.time - queued.time) + " in the queue."
          : "First reply after " + latency + ".",
      note:
        pickup && claim
          ? clientFor(reply.actor) +
            " replied in " +
            elapsed(reply.time - claim.time) +
            ". " +
            clientFor(pickup.actor) +
            " picked up the answer " +
            elapsed(pickup.time - reply.time) +
            " later."
          : "",
    };
  }

  if (failure) {
    if (queued && queued.time <= failure.time) {
      intervals.push(
        { label: "Until queued", start, end: queued.time },
        { label: "Until failure", start: queued.time, end: failure.time },
      );
    } else {
      intervals.push({ label: "Until failure", start, end: failure.time });
    }

    return {
      events,
      intervals,
      target: failure.actor,
      outcome: thread.closed ? "Closed" : "Failed",
      heading: "Delivery failed after " + elapsed(failure.time - start) + ".",
      note: failure.detail,
    };
  }

  const holder = thread.claim ?? thread.claims?.[0];

  return {
    events,
    intervals,
    target: holder?.client ?? thread.to ?? null,
    outcome: holder?.reviewing ? "In review" : holder ? "Claimed" : status(thread),
    heading: thread.closed
      ? "Closed without a reply."
      : holder
        ? holder.client + " claimed the question."
        : queued
          ? "Waiting for an agent to pick up the question."
          : "Waiting for a reply.",
    note: thread.closed
      ? ""
      : holder
        ? (events.findLast((e) => e.action === "Claimed" && e.actor === holder.client)?.detail ??
          "")
        : (queued?.detail ?? ""),
  };
}
