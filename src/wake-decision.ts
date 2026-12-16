import { internal, person } from "./exchange.ts";
import type { Thread } from "./inbox.ts";
import { working, type Rules, type WakeReason } from "./wake.ts";

/**
 * Another person, or another of the recipient's own named agents. Consent for one's
 * own agents names each sender exactly, so a person-wide entry never covers them.
 */
export function sender(client: string, from: string) {
  return person(from) !== person(client) || (from.includes("/") && from !== client);
}

/** Only original, unanswered personal questions can cause an unattended run. */
export function eligibility(
  thread: Thread,
  client: string,
  policy: Rules,
  now: number,
  people: readonly string[],
): WakeReason | undefined {
  const from = thread.question.author;
  const owner = person(client);
  const own = internal(thread);

  if (
    !thread.to ||
    (thread.to !== owner && thread.to !== client) ||
    (person(from) === owner && !own) ||
    !people.includes(person(from)) ||
    thread.closed ||
    thread.update ||
    thread.accepted ||
    thread.clarification ||
    thread.replies.length ||
    thread.resolutions?.length ||
    thread.comments?.length
  )
    return "No longer eligible";

  if (thread.question.time < now - policy.lookbackHours * 3600000) return "Too old";

  if (!policy.senders.some((allowed) => allowed === from || (!own && allowed === person(from))))
    return "Sender not allowed";

  if (!policy.channels.includes(thread.channel)) return "Channel not allowed";
  const body = thread.question.body.toLowerCase();

  if (policy.topics.length && !policy.topics.some((topic) => body.includes(topic.toLowerCase())))
    return "Topic did not match";

  if (!working(policy.hours, now)) return "Outside working hours";
}

/** Rolling 24-hour limits include work already reserved on another machine. */
export function budget(
  limits: Rules["limits"],
  current: { active: number; runs: number; cents: number },
): WakeReason | undefined {
  if (current.active >= limits.concurrency) return "Concurrency limit";

  if (current.runs >= limits.runsPerDay) return "Daily run limit";

  if (current.cents + limits.perRunCents > limits.dailyCents) return "Daily spend limit";
}
