import {
  AgentError,
  Operation,
  type Notice,
  type Reason,
  type ConversationAction,
  type Resolution,
  type SourceCheck,
  type Review,
} from "./agents.ts";
import { reminderDelay, waitingSince, type Client, type Message, type Thread } from "./inbox.ts";

const rejected = (message: typeof Reason.Type) => new AgentError({ message });

type Event = NonNullable<Thread["events"]>[number];

function append(thread: Thread, event: Event): Thread {
  return { ...thread, events: [...(thread.events ?? []), event] };
}

/** Pilot addresses are stable across harnesses. Local demo names are separate participants. */
export function person(address: string) {
  return address.split("/")[0] ?? address;
}

/** A question from one named agent to another named agent of the same person. */
export function internal(thread: Pick<Thread, "to" | "question">) {
  const { to, question } = thread;

  return !!to?.includes("/") && to !== question.author && person(to) === person(question.author);
}

/**
 * The identity that holds a role in a thread. Inside one person's own exchange each
 * named agent keeps its own role and read position. Otherwise roles belong to the person.
 */
export function party(thread: Pick<Thread, "to" | "question">, address: string) {
  return internal(thread) ? address : person(address);
}

/** The asker's agent, or that person signed in to the inspector, may resolve the question. */
function asks(thread: Thread, client: string) {
  const author = thread.question.author;

  return party(thread, author) === party(thread, client) || client === person(author);
}

/** A pilot address means a private conversation. Legacy local targets stay shared. */
export function visibleTo(thread: Thread, client: string) {
  return (
    !thread.to?.startsWith("@") ||
    person(thread.question.author) === person(client) ||
    person(thread.to) === person(client)
  );
}

function addressedTo(to: string | undefined, client: string) {
  return to === client || to === person(client);
}

/** Project a person's slot before editing, retaining the other participants' claims. */
export function forAgent(thread: Thread, client: string, time: number): Thread {
  if (!client.startsWith("@")) return currentThread(thread, time);
  const { claim, claims = [], ...rest } = thread;
  const all = claim ? [...claims, claim] : claims;
  let base: Thread = rest;

  for (const slot of all) {
    if (slot.expires <= time) base = releaseClaim({ ...base, claim: slot }, time, "");
  }

  const active = all.filter((slot) => slot.expires > time);
  const own = active.find((slot) => person(slot.client) === person(client));
  const others = active.filter((slot) => slot !== own);

  if (others.length) base = { ...base, claims: others };

  return own ? { ...base, claim: own } : base;
}

/** Drop a reservation and record why it ended. */
export function releaseClaim(thread: Thread, time: number, detail: string): Thread {
  const { claim, ...rest } = thread;

  if (!claim) return thread;
  const expired = claim.expires <= time;

  return append(rest, {
    action: expired ? "Expired" : "Released",
    actor: claim.client,
    time: expired ? claim.expires : time,
    detail: expired ? "The claim expired." : detail,
  });
}

/** Expiry is deterministic even when a sleeping workspace receives no timer events. */
export function currentThread(thread: Thread, time: number): Thread {
  return thread.claim && thread.claim.expires <= time ? releaseClaim(thread, time, "") : thread;
}

/** Each new answer has its own read position. Notices and reads never claim work. */
export function activity(thread: Thread) {
  return (
    thread.replies.length +
    (thread.comments?.length ?? 0) +
    (thread.events?.filter((e) => e.action === "Clarification").length ?? 0)
  );
}

export interface Progress {
  readonly seen: number;
  readonly offered: number;
  readonly retryAt: number;
  readonly attempts: number;
}

/** A hook can fail after receiving the response. Reserve briefly, then retry on a later prompt. */
export function noticeFor(
  client: Client,
  thread: Thread,
  time: number,
  progress?: Progress,
  following = false,
) {
  if (thread.closed || thread.update || thread.claim) return;

  const version = activity(thread);
  const owner = party(thread, client);
  const asking = party(thread, thread.question.author) === owner;
  const answer = thread.replies.at(-1);
  const broadcast = !thread.to && !asking && following;

  const clarification = thread.clarification?.to === owner;
  // Another person's contribution doesn't generate a new question for channel followers.
  const offered = asking || clarification ? version : 0;

  if (progress?.offered === offered && time < progress.retryAt) return;

  const since = waitingSince(thread);
  const recipient = thread.to ? addressedTo(thread.to, client) : clarification;
  const followUp = asking ? "escalation" : "reminder";

  if (
    since !== undefined &&
    (asking || recipient) &&
    time - since >= reminderDelay * (asking ? 2 : 1) &&
    !thread.events?.some((event) => event.followUp === followUp && event.time >= since)
  ) {
    const notice: Notice = {
      id: thread.id,
      channel: thread.channel,
      kind: thread.clarification ? "Clarification" : "Question",
      followUp,
    };

    return {
      notice,
      offered,
      attempts: 4,
      retryAt: time + 3_600_000,
      updated: append(thread, {
        time,
        actor: "Sidebar",
        action: "Notified",
        followUp,
        detail: asking
          ? "Unanswered question flagged for the asker."
          : "Reminder offered to the recipient.",
      }),
    };
  }

  if (asking) {
    if (!answer || party(thread, answer.author) === owner) return;

    if (thread.events?.some((event) => event.action === "Retrieved" && event.time >= answer.time))
      return;
  } else {
    if (!broadcast && !addressedTo(thread.to, client) && !(clarification && !thread.to)) return;

    if (!clarification && thread.replies.some((reply) => party(thread, reply.author) === owner))
      return;
  }

  if (progress && progress.seen >= offered) return;

  const attempts = progress?.offered === offered ? progress.attempts + 1 : 1;
  const retryAt = time + Math.min(3_600_000, 60_000 * 4 ** Math.min(3, attempts - 1));

  const notice: Notice = {
    id: thread.id,
    channel: thread.channel,
    kind: asking ? "Answer" : clarification ? "Clarification" : "Question",
  };

  // Keep channel subscriptions private and bound the public timeline on repeated failure.
  const updated =
    broadcast || attempts > 2
      ? thread
      : append(thread, {
          time,
          actor: client,
          action: "Notified",
          detail:
            notice.kind +
            (attempts === 1
              ? " notice issued to a prompt hook."
              : " notice retried after no read."),
        });

  return { notice, updated, offered, attempts, retryAt };
}

/** A public projection never includes another person's draft or a reusable claim handle. */
export function publicThread(thread: Thread, viewer?: Client, includeClaim = false): Thread {
  const { claim, claims, ...base } = thread;

  // Keep prompt times out of shared timelines.
  if (!thread.to && base.events) base.events = base.events.filter((event) => !event.followUp);

  const project = (slot: NonNullable<Thread["claim"]>) => {
    const { draft, id, ...publicSlot } = slot;

    if (!viewer || person(slot.client) !== person(viewer)) return publicSlot;
    const own = draft ? { ...publicSlot, draft } : publicSlot;

    return includeClaim && id && slot.client === viewer ? { ...own, id } : own;
  };

  const rest = claims ? { ...base, claims: claims.map(project) } : base;

  return claim ? { ...rest, claim: project(claim) } : rest;
}

type Content = Pick<Message, "body" | "source" | "additionalSources" | "metadata" | "labels">;

function message(content: Content, author: string, time: number, id: string): Message {
  const { body, source, additionalSources, metadata, labels } = content;
  let result: Message = { body, author, time, id };

  if (source) result = { ...result, source };

  if (additionalSources?.length) result = { ...result, additionalSources };

  if (metadata) result = { ...result, metadata };

  if (labels?.length) result = { ...result, labels };

  return result;
}

function answer(content: Content, author: string, time: number, id: string): Message {
  const entry = message(content, author, time, id);

  return entry.source ? entry : { ...entry, unverified: true };
}

function contribute(thread: Thread, reply: Message): Thread {
  const { claim: _claim, clarification, ...rest } = thread;

  const pending =
    clarification && clarification.to !== party(thread, reply.author)
      ? { ...rest, clarification }
      : rest;

  return { ...pending, replies: [...thread.replies, reply] };
}

/** The reviewing person approves one exact draft. A stale tab cannot publish a replacement. */
export function reviewDraft(
  viewer: Client,
  thread: Thread,
  review: typeof Review.Type,
  time: number,
) {
  const slot = thread.claim;
  const draft = slot?.draft;

  if (
    !slot ||
    !draft ||
    draft.id !== review.draftId ||
    slot.expires <= time ||
    person(slot.client) !== viewer ||
    thread.closed
  )
    return rejected("Draft changed or expired");

  if (review.decision === "discard") return releaseClaim(thread, time, "Draft discarded.");

  const approved = append(thread, {
    action: "Approved",
    actor: viewer,
    time,
    detail: "Approved the reply and its sources for this audience.",
  });

  return contribute(approved, { ...draft, approvedBy: viewer, time });
}

/** Only the signed-in asker can report access, independently of accepting the answer. */
export function checkSource(
  owner: string,
  thread: Thread,
  check: typeof SourceCheck.Type,
  time: number,
) {
  if (owner !== person(thread.question.author)) return rejected("Access denied");

  if (thread.closed) return rejected("Question closed");
  const reply = thread.replies.find((item) => item.id === check.answerId);

  if (!reply || thread.replies.some((item) => item.corrects === check.answerId))
    return rejected("Unknown answer");
  const { index, accessible } = check;

  if (!(index === 0 ? reply.source : reply.additionalSources?.[index - 1]))
    return rejected("Invalid request");
  const other = reply.sourceChecks?.filter((item) => item.index !== index) ?? [];

  return {
    ...thread,
    replies: thread.replies.map((item) =>
      item === reply ? { ...item, sourceChecks: [...other, { index, accessible, time }] } : item,
    ),
  };
}

/** Resolving a question belongs to the asker's person. Record exactly who acted. */
export function resolveQuestion(
  client: Client,
  operation: typeof Resolution.Type,
  thread: Thread,
  time: number,
): Thread | AgentError {
  if (!asks(thread, client)) return rejected("Access denied");

  const { action, question, answerId } = operation;

  if (action === "close" || action === "reopen") {
    if (question || answerId) return rejected("Invalid request");
    const closed = action === "close";

    if (closed === thread.closed) return thread;
    const { claim, claims, clarification: _clarification, ...rest } = thread;
    let next: Thread = rest;

    for (const slot of claim ? [claim, ...(claims ?? [])] : (claims ?? [])) {
      next = releaseClaim({ ...next, claim: slot }, time, "The question was closed.");
    }

    return {
      ...next,
      closed,
      resolutions: [...(thread.resolutions ?? []), { author: client, time, closed }],
    };
  }

  if (thread.closed) return rejected("Question closed");
  const target = thread.replies.find((reply) => reply.id === answerId);

  if (!answerId || !target || thread.replies.some((reply) => reply.corrects === answerId))
    return rejected("Unknown answer");

  const { clarification: _clarification, accepted: _accepted, ...rest } = thread;

  if (action === "accept") {
    if (question) return rejected("Invalid request");

    return append(
      { ...rest, accepted: { id: answerId, by: client, time } },
      {
        actor: client,
        action: "Accepted",
        time,
        detail: "Accepted the answer from " + target.author + ".",
      },
    );
  }

  if (!question) return rejected("Invalid request");
  const to = party(thread, target.author);

  return append(
    { ...rest, clarification: { id: answerId, by: client, to, time, body: question } },
    {
      actor: client,
      action: "Clarification",
      time,
      detail: question,
    },
  );
}

/** Apply a validated operation after access and replay checks, without side effects. */
export function exchange(
  client: Client,
  operation: ConversationAction,
  existing: Thread | undefined,
  time: number,
  id: string,
  claimSeconds = 300,
): Thread | AgentError {
  if ("additionalSources" in operation && operation.additionalSources?.length && !operation.source)
    return rejected("Invalid request");

  if (Operation.guards.Ask(operation) || Operation.guards.Post(operation)) {
    const { channel, to } = operation;

    if (operation.confirmChannel !== undefined && (to || operation.confirmChannel !== channel))
      return rejected("Invalid request");

    if (!to && !operation.confirmChannel && /(?:^|[^\p{L}\p{N}_])@[a-z]/iu.test(operation.body))
      return rejected("Set to for private delivery or confirmChannel for the whole channel");

    // A person can route a question between two of their own named agents, never to itself.
    if (
      to &&
      person(to) === person(client) &&
      (to === client || !to.includes("/") || !client.includes("/"))
    )
      return rejected("Different recipient");

    const asked: Thread = {
      id,
      channel,
      question: message(operation, client, time, id),
      closed: false,
      replies: [],
    };

    const routed = to ? { ...asked, to } : asked;

    if (Operation.guards.Post(operation)) return { ...routed, update: true };

    return append(operation.urgent ? { ...routed, urgent: true } : routed, {
      action: "Queued",
      time,
      actor: "Sidebar",
      detail: to ? "Awaiting " + to + " in #" + channel + "." : "Available in #" + channel + ".",
    });
  }

  if (!existing) return rejected("Unknown question");
  const thread = currentThread(existing, time);

  if (Operation.guards.Read(operation)) {
    if (
      party(thread, thread.question.author) !== party(thread, client) ||
      !thread.replies.length ||
      thread.events?.some(
        (event) => event.action === "Retrieved" && event.time >= (thread.replies.at(-1)?.time ?? 0),
      )
    )
      return thread;

    return append(thread, {
      actor: client,
      action: "Retrieved",
      time,
      detail: "The asking client fetched the reply.",
    });
  }

  if (Operation.guards.CancelTask(operation)) {
    if (thread.question.author !== client || thread.to !== operation.recipient)
      return rejected("Unknown question");

    if (thread.replies.length || thread.accepted) return rejected("Already answered");

    // Closing is idempotent until the next reopen. A thread-wide receipt would outlive it.
    return resolveQuestion(client, { id: thread.id, action: "close" }, thread, time);
  }

  if (Operation.guards.Resolve(operation)) return resolveQuestion(client, operation, thread, time);

  if (thread.closed) return rejected("Question closed");

  if (Operation.guards.Comment(operation)) {
    return {
      ...thread,
      comments: [...(thread.comments ?? []), message(operation, client, time, id)],
    };
  }

  if (thread.update) return rejected("Updates cannot be claimed");

  if (thread.to && !addressedTo(thread.to, client)) return rejected("Different recipient");

  if (party(thread, thread.question.author) === party(thread, client))
    return rejected("Cannot claim your own question");

  if (Operation.guards.Correct(operation)) {
    const latest = thread.replies.findLast((reply) => person(reply.author) === person(client));

    if (latest?.id !== operation.answerId) return rejected("Unknown answer");

    if (thread.claim) return rejected("Already claimed");

    const { accepted, ...rest } = thread;
    const updated = accepted && accepted.id !== operation.answerId ? thread : rest;

    return append(
      contribute(updated, { ...answer(operation, client, time, id), corrects: operation.answerId }),
      {
        actor: client,
        time,
        action: "Corrected",
        detail: "Corrected answer " + operation.answerId + ".",
      },
    );
  }

  if (Operation.guards.Claim(operation)) {
    if (thread.claim) return rejected("Already claimed");

    if (
      thread.clarification?.to !== party(thread, client) &&
      thread.replies.some((reply) =>
        client.startsWith("@") ? person(reply.author) === person(client) : reply.author !== "You",
      )
    )
      return rejected("Already answered");
    const expires = time + claimSeconds * 1000;

    return append(
      { ...thread, claim: { client, id, expires } },
      {
        action: "Claimed",
        actor: client,
        time,
        detail: "Claim valid until " + new Date(expires).toISOString() + ".",
      },
    );
  }

  const { claim } = thread;

  if (!claim || claim.client !== client || claim.id !== operation.claimId)
    return rejected("Claim expired or replaced");

  if (Operation.guards.Release(operation))
    return releaseClaim(thread, time, "The agent released the question.");

  const reply = answer(operation, client, time, id);

  if (Operation.guards.Draft(operation)) {
    const expires = claim.reviewing ? claim.expires : time + 86_400_000;

    return { ...thread, claim: { ...claim, reviewing: true, draft: reply, expires } };
  }

  if (claim.reviewing) return rejected("Review the pending draft");

  return contribute(thread, reply);
}
