import { type Match, type Operation } from "./agents.ts";
import { activity, internal, party, person } from "./exchange.ts";
import { overdue, type Message, type Thread } from "./inbox.ts";

type Query = Extract<Operation, { _tag: "Search" | "Inbox" }>;

/** Only run this on visible, projected threads, before pagination. */
export function matchesStatus(
  thread: Thread,
  query: Query,
  client: string,
  seen: number,
  now = Date.now(),
) {
  if (query.channel && query.channel !== thread.channel) return false;
  const owner = party(thread, client);
  const mine = party(thread, thread.question.author) === owner;

  switch (query.status) {
    case "open":
      return !thread.closed && !thread.update;
    case "overdue":
      return overdue(thread, now);
    case "waiting":
      return !thread.update && !thread.closed && (!thread.replies.length || !!thread.clarification);
    case "answered":
      return !!thread.replies.length;
    case "accepted":
      return !!thread.accepted;
    case "closed":
      return thread.closed;
    case "mine":
      return mine;
    case "replies":
      return mine && !!thread.replies.length;
    case "unread": {
      // The person's other agents can read this exchange but are not asked to act on it.
      if (internal(thread) && owner !== thread.to && !mine) return false;

      const latest = [thread.question, ...thread.replies, ...(thread.comments ?? [])].sort(
        (a, b) => b.time - a.time,
      )[0];

      const author =
        thread.clarification && thread.clarification.time >= (latest?.time ?? 0)
          ? thread.clarification.by
          : latest?.author;

      return !!author && party(thread, author) !== owner && seen < activity(thread);
    }

    default:
      return true;
  }
}

function matchingText(message: Message, text: string) {
  const includes = (value: string) => value.toLowerCase().includes(text);
  const sources = message.source ? [message.source, ...(message.additionalSources ?? [])] : [];

  const match = sources.find((ref) =>
    [ref.title, ref.excerpt, ref.revision, ref.locator, ref.date].some(
      (value) => value && includes(value),
    ),
  );

  if (match && text)
    return { source: match, excerpt: includes(match.excerpt) ? match.excerpt : match.title };

  if (
    ![
      message.body,
      ...(message.labels ?? []),
      ...Object.values(message.metadata ?? {}).map(String),
    ].some(includes)
  )
    return;

  return message.source
    ? { excerpt: message.body, source: message.source }
    : { excerpt: message.body };
}

/** One relevant hit per conversation. Never index draft text, even for its author. */
export function findMatch(
  thread: Thread,
  query: Extract<Query, { _tag: "Search" }>,
  link: string,
): typeof Match.Type | undefined {
  const messages = [thread.question, ...thread.replies, ...(thread.comments ?? [])];
  const { participant, label } = query;

  if (
    participant &&
    ![thread.to, ...messages.map((m) => m.author)].some(
      (address) => address && (address === participant || person(address) === participant),
    )
  )
    return;

  if (label && !messages.some((m) => m.labels?.includes(label))) return;

  const text = query.text?.toLowerCase() ?? "";

  for (const message of messages.sort((a, b) => b.time - a.time)) {
    const hit = matchingText(message, text);

    if (!hit) continue;
    const start = Math.max(0, hit.excerpt.toLowerCase().indexOf(text) - 60);

    return {
      ...hit,
      excerpt: hit.excerpt.slice(start, start + 240),
      author: message.author,
      time: message.time,
      id: thread.id,
      link,
    };
  }
}
