import { AgentError, Operation, type Notice, type Reason } from "./agents.ts";
import type { Client, Thread } from "./inbox.ts";

const rejected = (message: typeof Reason.Type) => new AgentError({ message });

type Event = NonNullable<Thread["events"]>[number];

function append(thread: Thread, event: Event): Thread {
  return { ...thread, events: [...(thread.events ?? []), event] };
}

/** Pilot addresses are stable across harnesses. Local demo names are separate participants. */
export function person(address: string) {
  return address.split("/")[0] ?? address;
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
  return thread.replies.length;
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
  if (thread.closed || thread.claim) return;

  const version = activity(thread);
  const owner = person(client);
  const asking = person(thread.question.author) === owner;
  const answer = thread.replies.at(-1);
  const broadcast = !thread.to && !asking && following;

  if (asking) {
    if (!answer || person(answer.author) === owner) return;

    if (thread.events?.some((event) => event.action === "Retrieved" && event.time >= answer.time))
      return;
  } else {
    if (!broadcast && !addressedTo(thread.to, client)) return;

    if (thread.replies.some((reply) => person(reply.author) === owner)) return;
  }

  // Another person's contribution doesn't generate a new question for channel followers.
  const offered = asking ? version : 0;

  if (
    progress &&
    (progress.seen >= offered || (progress.offered === offered && time < progress.retryAt))
  )
    return;

  const attempts = progress?.offered === offered ? progress.attempts + 1 : 1;
  const retryAt = time + Math.min(3_600_000, 60_000 * 4 ** Math.min(3, attempts - 1));

  const notice: Notice = {
    id: thread.id,
    channel: thread.channel,
    kind: asking ? "Answer" : "Question",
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

/** Apply a validated operation after access and replay checks, without side effects. */
export function exchange(
  client: Client,
  operation: Exclude<Operation, { _tag: "Connect" | "Inbox" | "Notices" }>,
  existing: Thread | undefined,
  time: number,
  id: string,
): Thread | AgentError {
  if (Operation.guards.Ask(operation)) {
    const { channel, body, to } = operation;

    if (to && person(to) === person(client)) return rejected("Different recipient");

    const asked: Thread = {
      id,
      channel,
      question: { author: client, time, body },
      closed: false,
      replies: [],
    };

    return append(to ? { ...asked, to } : asked, {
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
      person(thread.question.author) !== person(client) ||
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

  if (thread.closed) return rejected("Question closed");

  if (thread.to && !addressedTo(thread.to, client)) return rejected("Different recipient");

  if (person(thread.question.author) === person(client))
    return rejected("Cannot claim your own question");

  if (Operation.guards.Claim(operation)) {
    if (thread.claim) return rejected("Already claimed");

    if (
      thread.replies.some((reply) =>
        client.startsWith("@") ? person(reply.author) === person(client) : reply.author !== "You",
      )
    )
      return rejected("Already answered");
    const expires = time + 5 * 60_000;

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

  const { claim, ...rest } = thread;

  if (!claim || claim.client !== client || claim.id !== operation.claimId)
    return rejected("Claim expired or replaced");

  if (Operation.guards.Release(operation))
    return releaseClaim(thread, time, "The agent released the question.");

  const { body, source } = operation;

  const reply = { author: client, body, time };

  return {
    ...rest,
    replies: [...rest.replies, source ? { ...reply, source } : reply],
  };
}
