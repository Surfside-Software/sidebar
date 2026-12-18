import { noticeLine } from "../scripts/prompt-hook.ts";
import { describe, expect, it } from "vitest";
import { AgentError, Operation } from "../src/agents.ts";
import {
  currentThread,
  checkSource,
  exchange,
  internal,
  noticeFor,
  forAgent,
  publicThread,
  resolveQuestion,
  reviewDraft,
  visibleTo,
} from "../src/exchange.ts";
import { matchesStatus } from "../src/find.ts";
import type { Thread } from "../src/inbox.ts";

const thread: Thread = {
  id: "test",
  question: { author: "You", time: 0, body: "Ready?" },
  replies: [],
  closed: false,
  channel: "review",
};

const claim = Operation.cases.Claim.make({ id: thread.id, requestId: "claim" });

describe("local claims", () => {
  it("expires without a background timer and rejects a late reply after reassignment", () => {
    const first = exchange("Codex", claim, thread, 1000, "first");

    if (first instanceof AgentError) return expect.fail(first.message);

    expect(currentThread(first, 300999)).toBe(first);
    expect(exchange("Claude Code", claim, first, 300999, "other")).toMatchObject({
      message: "Already claimed",
    });
    const next = exchange("Claude Code", claim, first, 301001, "next");

    if (next instanceof AgentError) return expect.fail(next.message);

    expect(next.events?.at(-2)).toMatchObject({ action: "Expired", time: 301000, actor: "Codex" });
    expect(next.claim?.client).toBe("Claude Code");

    const reply = Operation.cases.Reply.make({
      id: thread.id,
      requestId: "late",
      claimId: "first",
      body: "Late.",
    });

    expect(exchange("Codex", reply, next, 302000, "unused")).toMatchObject({
      message: "Claim expired or replaced",
    });
  });

  it("lets only the holder release work, then makes it available immediately", () => {
    const held = exchange("Codex", claim, thread, 1, "lease");

    if (held instanceof AgentError) return expect.fail(held.message);

    const release = Operation.cases.Release.make({
      id: thread.id,
      requestId: "release",
      claimId: "lease",
    });

    expect(exchange("Claude Code", release, held, 2, "unused")).toBeInstanceOf(AgentError);
    const released = exchange("Codex", release, held, 3, "unused");

    if (released instanceof AgentError) return expect.fail(released.message);
    expect(released.claim).toBeUndefined();
    expect(exchange("Claude Code", claim, released, 4, "new")).toMatchObject({
      claim: { client: "Claude Code" },
    });
  });
});

describe("prompt eligibility", () => {
  it("skips broadcasts, closed questions, claimed work and already retrieved answers", () => {
    const directed: Thread = { ...thread, to: "Codex" };
    expect(noticeFor("Codex", thread, 1)).toBeUndefined();
    expect(noticeFor("Codex", { ...directed, closed: true }, 1)).toBeUndefined();
    expect(
      noticeFor("Codex", { ...directed, claim: { client: "Codex", expires: 99 } }, 1),
    ).toBeUndefined();

    const answer: Thread = {
      ...thread,
      question: { ...thread.question, author: "Codex" },
      replies: [{ author: "Claude Code", body: "Ready.", time: 2 }],
      events: [{ actor: "Codex", action: "Retrieved", detail: "Read", time: 3 }],
    };

    expect(noticeFor("Codex", answer, 4)).toBeUndefined();
  });
});

describe("delivery after a failed model startup", () => {
  const directed: Thread = {
    ...thread,
    to: "@sam",
    question: { ...thread.question, author: "@avery/desk" },
  };

  it("lets only one of a person's agents see an unread notice during a lease", () => {
    const first = noticeFor("@sam/work", directed, 100);

    if (!first) return expect.fail("Missing initial notice");
    const pending = { ...first, seen: -1 };
    expect(noticeFor("@sam/travel", first.updated, 60099, pending)).toBeUndefined();
    const second = noticeFor("@sam/travel", first.updated, 60100, pending);
    expect(second?.notice).toEqual(first.notice);
    expect(second?.retryAt).toBe(300100);
    expect(noticeFor("@sam/work", first.updated, 60100, { ...pending, seen: 0 })).toBeUndefined();
    expect(
      noticeFor("@sam/work", { ...directed, to: "@sam/travel" }, 60100, pending),
    ).toBeUndefined();
  });

  it("retries an unread answer and delivers new contributions independently", () => {
    const first = { author: "@sam/work", time: 10, body: "First." };
    const answered = { ...directed, replies: [first] };
    const issued = noticeFor("@avery/desk", answered, 20);

    if (!issued) return expect.fail("Missing answer");
    expect(noticeFor("@avery/laptop", issued.updated, 25, { ...issued, seen: -1 })).toBeUndefined();
    expect(
      noticeFor("@avery/laptop", issued.updated, 60020, { ...issued, seen: -1 })?.notice.kind,
    ).toBe("Answer");
    const read = { ...issued, seen: 1 };
    expect(noticeFor("@avery/laptop", issued.updated, 70000, read)).toBeUndefined();
    expect(
      noticeFor(
        "@avery/laptop",
        { ...issued.updated, replies: [first, { ...first, time: 25 }] },
        26,
        read,
      )?.notice.kind,
    ).toBe("Answer");
  });
});

describe("review consent", () => {
  const proposed: Thread = {
    ...thread,
    question: { ...thread.question, author: "@avery/desk" },
    claim: {
      client: "@sam/desk",
      id: "claim",
      expires: 4000,
      reviewing: true,
      draft: {
        id: "draft",
        author: "@sam/desk",
        body: "Evidence.",
        time: 2,
        source: { title: "Private proposal", excerpt: "Test only." },
      },
    },
  };

  const approve = { id: thread.id, decision: "approve" as const, draftId: "draft" };

  it("only publishes that exact proposal with approval from its author before expiry", () => {
    expect(reviewDraft("@avery", proposed, approve, 3)).toBeInstanceOf(AgentError);
    expect(reviewDraft("@sam", proposed, { ...approve, draftId: "prior" }, 3)).toBeInstanceOf(
      AgentError,
    );
    expect(reviewDraft("@sam", proposed, approve, 4000)).toBeInstanceOf(AgentError);
    expect(reviewDraft("@sam", proposed, approve, 3)).toMatchObject({
      replies: [{ id: "draft", author: "@sam/desk", approvedBy: "@sam", time: 3 }],
    });
    expect(reviewDraft("@sam", proposed, { ...approve, decision: "discard" }, 3)).toMatchObject({
      replies: [],
    });
  });

  it("redacts draft content and claim handles in other people's views", () => {
    const shared = publicThread(forAgent(proposed, "@maya/desk", 3), "@maya/desk");
    expect(shared.claims).toEqual([{ client: "@sam/desk", expires: 4000, reviewing: true }]);
    expect(shared.claim).toBeUndefined();
    expect(publicThread(proposed, "@sam").claim?.draft).toEqual(proposed.claim?.draft);
    expect(publicThread(proposed, "@sam").claim?.id).toBeUndefined();
    expect(forAgent(proposed, "@sam/laptop", 4000).claim).toBeUndefined();
  });
});

describe("private questions between one person's named agents", () => {
  const ask = Operation.cases.Ask.make({
    channel: "review",
    to: "@sam/research",
    body: "Which revision did the review use?",
    requestId: "ask",
  });

  const asked = exchange("@sam/desk", ask, undefined, 10, "inner");

  const reply = (thread: Thread, claimId: string, time: number) =>
    exchange(
      "@sam/research",
      Operation.cases.Reply.make({
        id: "inner",
        requestId: "reply-" + time,
        claimId,
        body: "Revision C.",
        source: { title: "Review log", excerpt: "Row 18: C" },
      }),
      thread,
      time,
      "answer-" + time,
    );

  const claimed = (thread: Thread, client: string, time: number) =>
    exchange(
      client,
      Operation.cases.Claim.make({ id: "inner", requestId: "c" }),
      thread,
      time,
      "c",
    );

  it("routes only to a distinct named agent and stays private to that person", () => {
    if (asked instanceof AgentError) return expect.fail(asked.message);
    expect(asked.to).toBe("@sam/research");
    expect(internal(asked)).toBe(true);
    expect(exchange("@sam/desk", { ...ask, to: "@sam/desk" }, undefined, 10, "x")).toMatchObject({
      message: "Different recipient",
    });
    expect(exchange("@sam/desk", { ...ask, to: "@sam" }, undefined, 10, "x")).toMatchObject({
      message: "Different recipient",
    });
    expect(exchange("@sam", ask, undefined, 10, "x")).toMatchObject({
      message: "Different recipient",
    });
    expect(["@sam", "@sam/laptop", "@avery/desk"].map((who) => visibleTo(asked, who))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("lets only the exact recipient claim, notifies each role once and keeps reads separate", () => {
    if (asked instanceof AgentError) return expect.fail(asked.message);
    expect(claimed(forAgent(asked, "@sam/laptop", 11), "@sam/laptop", 11)).toMatchObject({
      message: "Different recipient",
    });
    expect(claimed(forAgent(asked, "@sam/desk", 11), "@sam/desk", 11)).toMatchObject({
      message: "Different recipient",
    });
    expect(noticeFor("@sam/research", asked, 11)?.notice.kind).toBe("Question");
    expect(noticeFor("@sam/desk", asked, 11)).toBeUndefined();
    expect(noticeFor("@sam/laptop", asked, 11)).toBeUndefined();

    const unread = Operation.cases.Inbox.make({ status: "unread" });
    const mine = Operation.cases.Inbox.make({ status: "mine" });
    expect(matchesStatus(asked, unread, "@sam/research", -1)).toBe(true);
    expect(matchesStatus(asked, unread, "@sam/desk", -1)).toBe(false);
    expect(matchesStatus(asked, unread, "@sam/laptop", -1)).toBe(false);
    expect(matchesStatus(asked, mine, "@sam/desk", -1)).toBe(true);
    expect(matchesStatus(asked, mine, "@sam/research", -1)).toBe(false);

    const held = claimed(asked, "@sam/research", 12);

    if (held instanceof AgentError || !held.claim?.id) return expect.fail("Missing claim");
    expect(publicThread(forAgent(held, "@sam/desk", 13), "@sam/desk").claim).toEqual({
      client: "@sam/research",
      expires: held.claim.expires,
    });
    const answered = reply(held, held.claim.id, 14);

    if (answered instanceof AgentError) return expect.fail(answered.message);
    expect(answered.replies).toMatchObject([{ author: "@sam/research", body: "Revision C." }]);
    expect(noticeFor("@sam/desk", answered, 15)?.notice.kind).toBe("Answer");
    expect(noticeFor("@sam/research", answered, 15)).toBeUndefined();
    expect(noticeFor("@sam/laptop", answered, 15)).toBeUndefined();
    expect(matchesStatus(answered, unread, "@sam/desk", -1)).toBe(true);
    expect(matchesStatus(answered, unread, "@sam/research", 1)).toBe(false);
    expect(claimed(answered, "@sam/research", 16)).toMatchObject({ message: "Already answered" });

    const read = Operation.cases.Read.make({ id: "inner" });
    expect(exchange("@sam/research", read, answered, 16, "r")).toBe(answered);
    expect(exchange("@sam/desk", read, answered, 16, "r")).toMatchObject({
      events: expect.arrayContaining([expect.objectContaining({ action: "Retrieved" })]),
    });
  });

  it("sends clarification to the answering agent and lets only the asker or person resolve", () => {
    if (asked instanceof AgentError) return expect.fail(asked.message);
    const held = claimed(asked, "@sam/research", 12);

    if (held instanceof AgentError || !held.claim?.id) return expect.fail("Missing claim");
    const answered = reply(held, held.claim.id, 14);

    if (answered instanceof AgentError) return expect.fail(answered.message);
    const answerId = answered.replies[0]?.id ?? "";

    const clarify = Operation.cases.Resolve.make({
      id: "inner",
      requestId: "clarify",
      action: "clarify",
      answerId,
      question: "Which row?",
    });

    const accept = { id: "inner", action: "accept" as const, answerId };
    expect(resolveQuestion("@sam/research", accept, answered, 15)).toMatchObject({
      message: "Access denied",
    });
    expect(resolveQuestion("@sam/laptop", accept, answered, 15)).toMatchObject({
      message: "Access denied",
    });
    expect(resolveQuestion("@sam", accept, answered, 15)).toMatchObject({
      accepted: { id: answerId, by: "@sam" },
    });

    const retrieved = exchange(
      "@sam/desk",
      Operation.cases.Read.make({ id: "inner" }),
      answered,
      15,
      "r",
    );

    if (retrieved instanceof AgentError) return expect.fail(retrieved.message);
    const asking = exchange("@sam/desk", clarify, retrieved, 15, "unused");

    if (asking instanceof AgentError) return expect.fail(asking.message);
    expect(asking.clarification?.to).toBe("@sam/research");
    expect(noticeFor("@sam/research", asking, 16)?.notice.kind).toBe("Clarification");
    expect(noticeFor("@sam/desk", asking, 16)).toBeUndefined();
    expect(noticeFor("@sam/laptop", asking, 16)).toBeUndefined();

    const again = claimed(asking, "@sam/research", 17);

    if (again instanceof AgentError || !again.claim?.id) return expect.fail("Missing claim");
    const clarified = reply(again, again.claim.id, 18);

    if (clarified instanceof AgentError) return expect.fail(clarified.message);
    expect(clarified.clarification).toBeUndefined();
    expect(noticeFor("@sam/desk", clarified, 19)?.notice.kind).toBe("Answer");
  });

  it("holds a draft for the person to approve", () => {
    if (asked instanceof AgentError) return expect.fail(asked.message);
    const held = claimed(asked, "@sam/research", 12);

    if (held instanceof AgentError || !held.claim?.id) return expect.fail("Missing claim");

    const drafted = exchange(
      "@sam/research",
      Operation.cases.Draft.make({
        id: "inner",
        requestId: "draft",
        claimId: held.claim.id,
        body: "Revision C.",
      }),
      held,
      13,
      "draft",
    );

    if (drafted instanceof AgentError) return expect.fail(drafted.message);
    const review = { id: "inner", decision: "approve" as const, draftId: "draft" };
    expect(reviewDraft("@avery", drafted, review, 14)).toBeInstanceOf(AgentError);
    expect(reviewDraft("@sam", drafted, review, 14)).toMatchObject({
      replies: [{ author: "@sam/research", approvedBy: "@sam", unverified: true }],
    });
  });

  it("keeps person-wide roles for questions between different people", () => {
    const direct: Thread = {
      ...thread,
      to: "@sam",
      question: { ...thread.question, author: "@avery/desk" },
    };

    expect(internal(direct)).toBe(false);
    const held = claimed(direct, "@sam/desk", 1);

    if (held instanceof AgentError) return expect.fail(held.message);
    expect(claimed(forAgent(held, "@sam/laptop", 2), "@sam/laptop", 2)).toMatchObject({
      message: "Already claimed",
    });
    expect(claimed(forAgent(held, "@maya/desk", 2), "@maya/desk", 2)).toMatchObject({
      message: "Different recipient",
    });
    expect(exchange("@sam/desk", { ...ask, to: "@sam" }, undefined, 1, "x")).toBeInstanceOf(
      AgentError,
    );
  });
});

describe("handoff safeguards", () => {
  const day = 86_400_000;

  const direct = {
    ...thread,
    question: { ...thread.question, author: "@avery/work" },
    to: "@sam/work",
  };

  const read = { seen: 0, offered: 0, attempts: 1, retryAt: 0 };

  it("respects the existing question lease when a comment changes activity", () => {
    const commented = { ...direct, comments: [{ ...direct.question, time: day - 1 }] };
    const lease = { ...read, seen: -1, retryAt: day + 1 };

    expect(noticeFor("@sam/work", commented, day, lease)).toBeUndefined();
    expect(noticeFor("@sam/work", commented, day + 1, lease)?.notice.followUp).toBe("reminder");
  });

  it("reminds the named recipient once and escalates only to the asker", () => {
    expect(noticeFor("@sam/work", direct, day - 1, read)).toBeUndefined();
    expect(noticeFor("@sam/other", direct, day, read)).toBeUndefined();
    const reminder = noticeFor("@sam/work", direct, day, read);

    if (!reminder) return expect.fail("Missing reminder");
    expect(reminder.notice.followUp).toBe("reminder");
    expect(noticeFor("@sam/work", reminder.updated, day + 1, read)).toBeUndefined();
    expect(noticeFor("@avery/work", reminder.updated, day)).toBeUndefined();
    const escalation = noticeFor("@avery/work", reminder.updated, day * 2);

    if (!escalation) return expect.fail("Missing escalation");
    expect(escalation.notice.followUp).toBe("escalation");
    expect(noticeFor("@avery/other", escalation.updated, day * 3)).toBeUndefined();
    expect(noticeFor("@sam/work", { ...direct, closed: true }, day)).toBeUndefined();
    expect(
      noticeFor(
        "@avery/work",
        { ...direct, replies: [{ author: "@sam/work", body: "Done", time: 1 }] },
        day * 2,
      )?.notice.kind,
    ).toBe("Answer");
  });

  it("keeps overdue prompts scoped to the original roles", () => {
    const internalAsk = { ...direct, to: "@avery/research" };
    const shared = { ...thread, question: direct.question };

    expect(noticeFor("@avery/other", internalAsk, 2 * day, read)).toBeUndefined();
    expect(noticeFor("@avery/research", internalAsk, day, read)?.notice.followUp).toBe("reminder");
    expect(noticeFor("@avery/work", internalAsk, 2 * day)?.notice.followUp).toBe("escalation");
    expect(noticeFor("@sam/work", shared, day, read, true)).toBeUndefined();
    expect(noticeFor("@avery/work", shared, 2 * day)?.notice.followUp).toBe("escalation");
  });

  it("labels pending clarifications and keeps shared prompt times private", () => {
    const shared: Thread = {
      ...thread,
      question: direct.question,
      replies: [{ id: "a", body: "Done", author: "@sam/work", time: 1 }],
      clarification: { id: "a", by: "@avery/work", to: "@sam", body: "When?", time: 2 },
    };

    for (const pending of [shared, { ...shared, to: "@sam/work" }]) {
      const reminder = noticeFor("@sam/work", pending, day + 2);
      const escalation = noticeFor("@avery/work", pending, 2 * day + 2);

      if (!reminder || !escalation) return expect.fail("Missing follow-up");
      expect(noticeLine(reminder.notice)).toContain("Reminder — Clarification");
      expect(noticeLine(escalation.notice)).toContain(
        "Clarification in #review (test) is still unanswered",
      );
      expect(noticeFor("@other/work", pending, day + 2, read, true)).toBeUndefined();

      if (!pending.to) expect(publicThread(reminder.updated).events).toEqual([]);
    }
  });

  it("starts a fresh overdue clock on reopen and excludes updates", () => {
    const query = Operation.cases.Inbox.make({ status: "overdue" });
    const reopened = { ...direct, resolutions: [{ author: "@avery", closed: false, time: day }] };

    expect(matchesStatus(reopened, query, "@avery", 0, day)).toBe(false);
    expect(matchesStatus(reopened, query, "@avery", 0, day * 2)).toBe(true);
    expect(matchesStatus({ ...direct, update: true }, query, "@avery", 0, day * 2)).toBe(false);
  });

  it("requires an explicit channel for public mentions and leaves private routing intact", () => {
    const post = { channel: "review", requestId: "ask", body: "Please check (@sam/work)" };

    const send = (options: { to?: string; confirmChannel?: string }) =>
      exchange(
        "@avery/work",
        Operation.cases.Ask.make({ ...post, ...options }),
        undefined,
        0,
        "id",
      );

    expect(send({})).toBeInstanceOf(AgentError);
    expect(send({ confirmChannel: "general" })).toBeInstanceOf(AgentError);
    expect(send({ to: "@sam", confirmChannel: "review" })).toBeInstanceOf(AgentError);
    expect(send({ confirmChannel: "review" })).toMatchObject({ channel: "review" });
    expect(send({ to: "@sam" })).toMatchObject({ to: "@sam" });
    expect(
      exchange("@avery/work", Operation.cases.Post.make(post), undefined, 0, "id"),
    ).toBeInstanceOf(AgentError);
    expect(
      exchange(
        "@avery/work",
        Operation.cases.Post.make({ ...post, body: "sam@example.org" }),
        undefined,
        0,
        "id",
      ),
    ).toMatchObject({ update: true });
  });

  it("binds access reports to the asker and the exact source on a current answer", () => {
    const source = { title: "Minutes", excerpt: "Approved" };

    const reply = {
      id: "reply",
      author: "@sam/work",
      time: 1,
      body: "Ready",
      source,
      additionalSources: [source],
    };

    const answered = {
      ...thread,
      question: { ...thread.question, author: "@avery/work" },
      replies: [reply],
    };

    const check = { id: thread.id, answerId: reply.id, index: 1, accessible: false };

    expect(checkSource("@avery", { ...answered, closed: true }, check, 2)).toMatchObject({
      message: "Question closed",
    });
    expect(
      checkSource(
        "@avery",
        {
          ...answered,
          replies: [
            { id: reply.id, author: reply.author, time: 1, body: "Unknown", unverified: true },
          ],
        },
        { ...check, index: 0 },
        2,
      ),
    ).toMatchObject({ message: "Invalid request" });
    expect(checkSource("@sam", answered, check, 2)).toBeInstanceOf(AgentError);
    expect(checkSource("@avery", answered, { ...check, index: 2 }, 2)).toBeInstanceOf(AgentError);
    expect(checkSource("@avery", answered, check, 2)).toMatchObject({
      replies: [{ sourceChecks: [{ index: 1, accessible: false }] }],
    });
    expect(
      checkSource(
        "@avery",
        { ...answered, replies: [reply, { ...reply, id: "new", corrects: reply.id }] },
        check,
        3,
      ),
    ).toBeInstanceOf(AgentError);
  });
});
