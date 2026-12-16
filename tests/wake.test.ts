import { describe, expect, it } from "vitest";
import { Schema } from "effect";
import type { Thread } from "../src/inbox.ts";
import { Rules, working } from "../src/wake.ts";
import { budget, eligibility, sender } from "../src/wake-decision.ts";

const rules = Rules.make({
  channels: ["review"],
  senders: ["@avery"],
  topics: ["revision"],
  hours: { days: [1, 2, 3, 4, 5], zone: "America/New_York", start: "09:00", end: "17:00" },
  limits: { seconds: 30, runsPerDay: 3, concurrency: 1, perRunCents: 6, dailyCents: 10 },
  lookbackHours: 12,
});

const time = Date.parse("2026-12-14T15:00:00Z");

const thread: Thread = {
  id: "one",
  to: "@sam",
  channel: "review",
  closed: false,
  replies: [],
  question: { body: "Revision date?", author: "@avery/desk", time },
};

const check = (changes: Partial<Thread>, policy = rules, now = time) =>
  eligibility({ ...thread, ...changes }, "@sam/work", policy, now, ["@avery", "@sam", "@lee"]);

describe("deterministic wake decisions", () => {
  it("requires a fresh explicit question and an approved sender, topic and audience", () => {
    expect(check({})).toBeUndefined();
    expect(check({ to: "@sam/work" })).toBeUndefined();
    expect(check({ to: "@sam/other" })).toBe("No longer eligible");
    expect(check({ to: "@lee" })).toBe("No longer eligible");
    expect(check({ update: true })).toBe("No longer eligible");
    expect(check({ question: { ...thread.question, author: "@sam/laptop" } })).toBe(
      "No longer eligible",
    );
    expect(check({ question: { ...thread.question, author: "@lee" } })).toBe("Sender not allowed");
    expect(check({ channel: "other" })).toBe("Channel not allowed");
    expect(check({ question: { ...thread.question, body: "Other?" } })).toBe("Topic did not match");
    expect(check({ replies: [thread.question] })).toBe("No longer eligible");
    expect(check({ comments: [thread.question] })).toBe("No longer eligible");
    expect(check({ resolutions: [{ author: "@avery", time, closed: false }] })).toBe(
      "No longer eligible",
    );
    expect(check({}, rules, time + 13 * 3600000)).toBe("Too old");
    expect(check({}, rules, time + 8 * 3600000)).toBe("Outside working hours");
    expect(Schema.is(Rules)({ ...rules, senders: [] })).toBe(false);
    expect(Schema.is(Rules)({ ...rules, hours: { ...rules.hours, zone: "_invalid_" } })).toBe(
      false,
    );
  });

  it("handles working days, daylight saving, exclusive end and overnight hours in the recipient's zone", () => {
    expect(working(rules.hours, Date.parse("2026-07-13T13:00:00Z"))).toBe(true);
    expect(working(rules.hours, Date.parse("2026-12-14T13:00:00Z"))).toBe(false);
    expect(working(rules.hours, Date.parse("2026-12-14T22:00:00Z"))).toBe(false);
    const late = { ...rules.hours, start: "22:00", end: "02:00" };
    expect(working(late, Date.parse("2026-12-19T06:59:00Z"))).toBe(true);
    expect(working(late, Date.parse("2026-12-19T07:00:00Z"))).toBe(false);
    expect(working(late, Date.parse("2026-12-20T06:59:00Z"))).toBe(false);
  });

  it("accounts for simultaneous reservations and reserves the full spend ceiling before starting", () => {
    expect(budget(rules.limits, { active: 0, runs: 1, cents: 4 })).toBeUndefined();
    expect(budget(rules.limits, { active: 1, runs: 1, cents: 0 })).toBe("Concurrency limit");
    expect(budget(rules.limits, { active: 0, runs: 3, cents: 0 })).toBe("Daily run limit");
    expect(budget(rules.limits, { active: 0, runs: 1, cents: 5 })).toBe("Daily spend limit");
  });
});

describe("wake between one person's agents", () => {
  const inner: Thread = {
    ...thread,
    to: "@sam/research",
    question: { ...thread.question, author: "@sam/desk" },
  };

  const own = (changes: Partial<Thread>, senders: string[], client = "@sam/research") =>
    eligibility({ ...inner, ...changes }, client, { ...rules, senders }, time, ["@avery", "@sam"]);

  it("requires consent naming the exact sending agent", () => {
    expect(own({}, ["@sam/desk"])).toBeUndefined();
    expect(own({}, ["@sam"])).toBe("Sender not allowed");
    expect(own({}, ["@sam/laptop"])).toBe("Sender not allowed");
    expect(own({}, ["@sam/desk"], "@sam/laptop")).toBe("No longer eligible");
    expect(own({ to: "@sam" }, ["@sam/desk", "@sam"])).toBe("No longer eligible");
    expect([
      sender("@sam/research", "@sam/desk"),
      sender("@sam/research", "@sam"),
      sender("@sam/research", "@sam/research"),
      sender("@sam/research", "@avery"),
    ]).toEqual([true, false, false, true]);
  });

  it("never wakes for replies, clarifications or later activity, so runs cannot chain", () => {
    const answer = { ...inner.question, author: "@sam/research" };
    const clarification = { id: "a", by: "@sam/desk", to: "@sam/research", body: "Row?", time };
    expect(own({ replies: [answer] }, ["@sam/desk"])).toBe("No longer eligible");
    expect(own({ clarification }, ["@sam/desk"])).toBe("No longer eligible");
    expect(own({ comments: [answer] }, ["@sam/desk"])).toBe("No longer eligible");
    expect(own({ update: true }, ["@sam/desk"])).toBe("No longer eligible");
  });
});
