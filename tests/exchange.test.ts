import { describe, expect, it } from "vitest";
import { AgentError, Operation } from "../src/agents.ts";
import {
  currentThread,
  exchange,
  noticeFor,
  forAgent,
  publicThread,
  reviewDraft,
} from "../src/exchange.ts";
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
