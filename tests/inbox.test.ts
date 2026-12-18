import { describe, expect, it } from "vitest";
import { visibleThreads } from "../src/inspector-model.ts";
import { sampleThreads } from "../src/sample.ts";
import { delivery, traceEvents } from "../src/trace.ts";

describe("delivery inspector", () => {
  const threads = sampleThreads(0);
  it("searches reply sources within the selected channel", () => {
    const search = "  DRAWING SET  ";
    expect(
      visibleThreads({ threads, search, filter: "All", channel: "review" }).map((t) => t.id),
    ).toEqual(["revision"]);
    expect(visibleThreads({ threads, search, filter: "All", channel: "engineering" })).toEqual([]);
  });
  it("separates waiting, answered and closed questions", () => {
    const scope = { threads, channel: null, search: "" };
    expect(visibleThreads({ ...scope, filter: "Waiting" }).map((t) => t.id)).toEqual([
      "icons",
      "notes",
    ]);
    expect(
      visibleThreads({ ...scope, filter: "Overdue", fetchedAt: 86_400_000 }).map((t) => t.id),
    ).toEqual(["icons", "notes"]);
    expect(visibleThreads({ ...scope, filter: "Answered" }).map((t) => t.id)).toEqual([
      "revision",
      "deploy",
    ]);
    expect(visibleThreads({ ...scope, filter: "Closed" }).map((t) => t.id)).toEqual([
      "scope",
      "tokens",
    ]);
  });
  it("combines author, agent, status, handoff and channel terms", () => {
    expect(
      visibleThreads({
        threads,
        filter: "Answered",
        channel: null,
        search: "Sam Claude claimed #review",
      }).map((t) => t.id),
    ).toEqual(["revision"]);
  });
  it("measures only the first reply, without attributing unobserved work", () => {
    const [review, deploy, failure, waiting] = threads;

    if (!review || !deploy || !failure || !waiting) return expect.fail("Missing sample exchange");

    const { intervals, outcome } = delivery(review);

    expect(outcome).toBe("14m to reply");
    expect(intervals.map(({ start, end }) => end - start)).toEqual([664000, 175000, 45000]);
    expect(delivery(deploy).intervals).toEqual([
      { label: "Until reply", start: deploy.question.time, end: deploy.question.time + 1080000 },
    ]);
    expect(delivery(failure).outcome).toBe("Failed");
    expect(delivery(waiting).intervals).toEqual([]);
    expect(visibleThreads({ threads, filter: "Failed", channel: null, search: "" })).toEqual([
      failure,
    ]);
  });

  it("never adds simulated routing to console writes", () => {
    const events = traceEvents({
      id: "local",
      question: { author: "You", time: 1, body: "Hello?" },
      replies: [{ author: "You", time: 3, body: "Here" }],
      channel: "design",
      closed: false,
      resolutions: [
        { time: 4, author: "You", closed: true },
        { time: 5, author: "You", closed: false },
      ],
    });

    expect(events.map((event) => event.action)).toEqual(["Asked", "Replied", "Closed", "Reopened"]);
  });
});
