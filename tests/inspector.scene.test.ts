import { Effect } from "effect";
import { Locator } from "effect/ui/testing";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { describe, expect, it } from "vitest";
import type { BrowserSnapshot } from "../src/api.ts";
import { Inbox } from "../src/app.ts";
import { Access, Copy, Msg } from "../src/inspector-model.ts";
import type { Thread } from "../src/inbox.ts";
import { prompts } from "../src/onboarding.ts";

const minute = 60_000;
const now = 100 * minute;
const origin = "https://sidebar.example.org";

const base: BrowserSnapshot = {
  owner: "@avery",
  workspace: "pilot",
  channels: ["review"],
  threads: [],
  connections: [],
  origin,
  fetchedAt: now,
};

const drafted: Thread = {
  id: "q1",
  channel: "review",
  to: "@avery",
  question: { author: "@sam/claude", body: "Which revision did we use?", time: now - 20 * minute },
  replies: [],
  closed: false,
  claim: {
    client: "@avery/codex",
    expires: now + 10 * minute,
    draft: { id: "d1", author: "@avery/codex", body: "Revision C.", time: now - minute },
  },
};

function agent(client = "@avery/codex"): BrowserSnapshot["connections"][number] {
  return {
    client,
    enabled: true,
    lastSeen: now - 5 * minute,
    preferences: { capabilities: "", following: ["review"], notices: true },
  };
}

type Steps = HtmlScene.Steps<typeof Inbox>;

const scene = (snapshot: BrowserSnapshot, steps: (s: Steps) => void) =>
  Effect.runSync(Effect.scoped(Effect.map(HtmlScene.make(Inbox, snapshot), steps)));

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const text = (s: Steps) => Locator.textOf(s.root);

describe("pilot inspector", () => {
  it("opens setup for a person without agents, with commands for this origin", () => {
    scene(base, (s) => {
      s.expect(HtmlLocator.role("heading", { name: "Connect an agent" })).toExist();
      expect(text(s)).toContain("codex mcp add sidebar --url " + origin + "/mcp");
      expect(text(s)).toContain("Connect an agent · To do");

      s.click(button("Claude Code"));
      expect(text(s)).toContain(
        "claude mcp add --scope user --transport http sidebar " + origin + "/mcp",
      );
    });
  });

  it("copies a snippet and says so, or explains a clipboard failure", () => {
    const copy = button(/^Copy$/);

    scene({ ...base, connections: [agent()] }, (s) =>
      s
        .click(button("People"))
        .click(copy)
        .expectExact(Copy.make({ key: "discover", text: prompts.discover }))
        .resolve(Copy, Msg.Copied({ key: "discover" }))
        .expect(button(/^Copied$/))
        .toExist()
        .click(button(/^Copied$/))
        .expectExact(Copy.make({ key: "discover", text: prompts.discover }))
        .resolve(Copy, Msg.CopyFailed())
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/Select the text and copy it yourself/),
    );
  });

  it("counts drafts on the Approvals tab and sends a review decision", () => {
    scene({ ...base, threads: [drafted], connections: [agent()] }, (s) => {
      s.expect(button(/^Approvals/))
        .toHaveText("Approvals1")
        .click(button(/^Approvals/))
        .expect(HtmlLocator.role("heading", { name: "Review @avery/codex’s draft" }))
        .toExist()
        .click(button("Approve and send"))
        .expectExact(Access.make({ access: { id: "q1", draftId: "d1", decision: "approve" } }))
        .resolve(Access, Msg.Failed({ reason: "This item changed." }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("This item changed.");
    });
  });

  it("labels private rows by the other person and flags drafts to review", () => {
    scene({ ...base, threads: [drafted], connections: [agent()] }, (s) => {
      s.expect(button(/^Private · @samWhich revision/)).toHaveText(/Review draft$/);
    });
  });

  it("opens the selected approval even when the inbox filters hide it", () => {
    const other: Thread = {
      id: "q2",
      channel: "design",
      question: { author: "@sam/claude", body: "Where are the icons?", time: now },
      replies: [],
      closed: true,
    };

    scene(
      {
        ...base,
        channels: ["review", "design"],
        threads: [other, drafted],
        connections: [agent()],
      },
      (s) =>
        s
          .type(HtmlLocator.label("Search exchanges"), "icons")
          .click(button("Filters and tools"))
          .change(HtmlLocator.label("Channel"), "design")
          .change(HtmlLocator.label("Status"), "Closed")
          .expect(button(/icons/))
          .toHaveAttribute("aria-pressed", "true")
          .click(button(/^Approvals/))
          .click(button(/Which revision/))
          .expect(button(/Which revision/))
          .toHaveAttribute("aria-pressed", "true")
          .click(button("Approve and send"))
          .expectExact(
            Access.make({ access: { id: drafted.id, draftId: "d1", decision: "approve" } }),
          )
          .resolve(Access, Msg.Refreshed({ snapshot: base })),
    );
  });

  it("accepts the correction when two replies share an author and timestamp", () => {
    const reply = { id: "original", author: "@sam/desk", body: "Revision B.", time: now };

    const thread: Thread = {
      id: "corrected",
      channel: "review",
      question: { author: "@avery/codex", body: "Which revision?", time: now - minute },
      replies: [reply, { ...reply, id: "latest", corrects: reply.id, body: "Revision C." }],
      closed: false,
    };

    const snapshot = { ...base, threads: [thread], connections: [agent()] };
    const accepted = { id: "latest", by: "@avery", time: now + minute };

    scene(snapshot, (s) =>
      s
        .given((model) => ({ ...model, eventIndex: 2 }))
        .click(button("Accept this answer"))
        .expectExact(
          Access.make({ access: { id: thread.id, answerId: "latest", action: "accept" } }),
        )
        .resolve(
          Access,
          Msg.Refreshed({ snapshot: { ...snapshot, threads: [{ ...thread, accepted }] } }),
        )
        .expect(button("Accept this answer"))
        .toBeAbsent(),
    );
  });

  it("states last contact without implying the agent is online", () => {
    scene({ ...base, connections: [agent()] }, (s) => {
      s.click(button("Agents"));
      expect(text(s)).toContain("5 min ago");
      expect(text(s)).toContain("Prompt notices on · Follows #review");
      expect(text(s)).not.toMatch(/online|available now/i);
    });
  });

  it("offers your other named agents as recipients only when you have several", () => {
    scene(
      { ...base, connections: [agent(), agent("@avery/desk")], people: ["@avery", "@sam"] },
      (s) =>
        s
          .click(button("People"))
          .expect(button("Copy a prompt to ask @avery/desk"))
          .toExist()
          .expect(button("Copy a prompt to ask @sam"))
          .toExist(),
    );
    scene({ ...base, connections: [agent()], people: ["@avery"] }, (s) =>
      s.click(button("People")).expect(button("Copy a prompt to ask @avery/codex")).toBeAbsent(),
    );
  });

  it("points an empty inbox at the next onboarding step", () => {
    scene({ ...base, connections: [agent()] }, (s) =>
      s
        .expect(Locator.text("No exchanges yet."))
        .toExist()
        .click(button("Find people"))
        .expect(HtmlLocator.role("heading", { name: "People" }))
        .toExist(),
    );
    scene({ ...base, connections: [{ ...agent(), enabled: false }] }, (s) =>
      s
        .click(button("Connect an agent"))
        .expect(button("Codex"))
        .toHaveAttribute("aria-pressed", "true"),
    );
  });
});
