import { describe, expect, it } from "vitest";
import { AgentError, Operation } from "../src/agents.ts";
import { currentThread, exchange, noticeFor } from "../src/exchange.ts";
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
