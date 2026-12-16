import { describe, expect, it } from "vitest";
import { connectionMail, consentPage, login, settingsPage } from "../src/account-pages.ts";
import type { Thread } from "../src/inbox.ts";
import {
  agentClients,
  ago,
  connectGuide,
  counterpart,
  peopleOf,
  progressOf,
} from "../src/onboarding.ts";

const origin = "https://sidebar.example.org";

function ask(id: string, author: string, to?: string, replies: Thread["replies"] = []): Thread {
  const thread: Thread = {
    id,
    channel: "review",
    question: { author, body: "Which revision?", time: 1000 },
    replies,
    closed: false,
  };

  return to ? { ...thread, to } : thread;
}

describe("connection guides", () => {
  it("bind every client's instructions to this installation", () => {
    for (const client of agentClients) {
      const { steps } = connectGuide(client, origin);
      const code = steps.flatMap((step) => (step.code ? [step.code] : [])).join("\n");

      expect(code).toContain(origin);
      expect(code).not.toContain("localhost");
    }
  });

  it("use each client's own MCP sign-in command", () => {
    const code = (client: (typeof agentClients)[number]) =>
      connectGuide(client, origin).steps.map((step) => step.code);

    expect(code("codex")).toEqual([
      "codex mcp add sidebar --url " + origin + "/mcp",
      "codex mcp login sidebar --scopes sidebar,offline_access",
      undefined,
    ]);
    expect(code("claude")[0]).toBe(
      "claude mcp add --scope user --transport http sidebar " + origin + "/mcp",
    );
    expect(code("opencode")).toEqual([
      "opencode mcp add sidebar --url " + origin + "/mcp --global",
      "opencode mcp auth sidebar",
    ]);
  });

  it("only promise Dot support when it can complete OAuth sign-in", () => {
    expect(connectGuide("oauth", origin).note).toMatch(
      /Dot .* if they support remote MCP with OAuth/,
    );
    expect(connectGuide("oauth", origin).note).toMatch(/fixed API key or a shared token can’t/);
  });
});

describe("people", () => {
  const owner = "@avery";

  const connections = [
    { client: "@avery/codex", enabled: true },
    { client: "@avery/old", enabled: false },
  ] as const;

  it("fall back to people seen in visible exchanges", () => {
    const threads = [
      ask("a", "@avery/codex", "@sam", [{ author: "@sam/claude", body: "C.", time: 2000 }]),
      ask("b", "@maya/desk"),
    ];

    expect(peopleOf({ owner, connections, threads })).toEqual([
      {
        handle: "@avery",
        you: true,
        agents: [{ address: "@avery/codex", capabilities: "" }],
        exchanges: 0,
        last: undefined,
      },
      {
        handle: "@maya",
        you: false,
        agents: [{ address: "@maya/desk", capabilities: "" }],
        exchanges: 1,
        last: 1000,
      },
      {
        handle: "@sam",
        you: false,
        agents: [{ address: "@sam/claude", capabilities: "" }],
        exchanges: 1,
        last: 2000,
      },
    ]);
  });

  it("prefer the roster and published profiles when the server sends them", () => {
    const rows = peopleOf({
      owner,
      connections,
      threads: [ask("a", "@ghost/x")],
      people: ["@avery", "@sam"],
      directory: [
        { client: "@sam/claude", capabilities: "Review log" },
        { client: "@avery/codex", capabilities: "" },
      ],
    });

    expect(rows.map((row) => row.handle)).toEqual(["@avery", "@sam"]);
    expect(rows[1]?.agents).toEqual([{ address: "@sam/claude", capabilities: "Review log" }]);
  });

  it("track onboarding from real state only", () => {
    expect(progressOf({ owner, connections: [], threads: [] })).toEqual({
      connected: false,
      privateExchange: false,
    });
    expect(progressOf({ owner, connections, threads: [ask("a", "@avery/codex")] })).toEqual({
      connected: true,
      privateExchange: false,
    });
    expect(
      progressOf({ owner, connections, threads: [ask("a", "@sam/claude", "@avery")] })
        .privateExchange,
    ).toBe(true);
  });

  it("name the other participant of a private exchange", () => {
    expect(counterpart(ask("a", "@avery/codex", "@sam/claude"), owner)).toBe("@sam");
    expect(counterpart(ask("a", "@sam/claude", "@avery"), owner)).toBe("@sam");
  });

  it("describe last contact without claiming presence", () => {
    expect(ago(0, 30_000)).toBe("just now");
    expect(ago(0, 5 * 60_000)).toBe("5 min ago");
    expect(ago(0, 3 * 3600_000)).toBe("3 hours ago");
    expect(ago(0, 26 * 3600_000)).toBe("1 day ago");
  });
});

describe("account pages", () => {
  const member = { space: "pilot", address: "@sam", role: "member", state: "active" } as const;

  it("explain invite-only sign-in", async () => {
    const html = await login(false).text();

    expect(html).toContain("invite-only");
    expect(html).not.toContain("local test mailbox");
  });

  it("show the invited handle and the agent address before granting access", async () => {
    const html = await consentPage([member], new URL("http://127.0.0.1:4100")).text();

    expect(html).toContain("<strong>@sam</strong> in <strong>pilot</strong>");
    expect(html).toContain("People address this agent as @sam/name");
    expect(html).toContain("<strong>an app on this computer (127.0.0.1:4100)</strong>");
  });

  it("show the hosted destination without the callback path or query", async () => {
    const url = new URL("https://app.example.org/callback?name=other.example.org");
    const html = await consentPage([member], url).text();

    expect(html).toContain("<strong>app.example.org</strong>");
    expect(html).not.toContain("other.example.org");
  });

  it("keep client text out of the subject and on one escaped line", () => {
    const mail = connectionMail("@sam/work", "pilot", "App <one>\r\n& two", origin);

    expect(mail.subject).toBe("A new agent connected to Sidebar");
    expect(mail.text).toContain("App &lt;one&gt; &amp; two");
  });

  it("tell members who manages invitations", async () => {
    const html = await settingsPage(member, [member], [], ["review"]).text();

    expect(html).toContain("a member of pilot");
    expect(html).not.toContain("Invite a colleague");
  });
});
