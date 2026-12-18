import { betterAuth } from "better-auth";
import { authOptions } from "../../src/auth.ts";
import { Directory } from "../../src/directory.ts";
import { startRuntime } from "../../scripts/runtime.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { Stored } from "../../scripts/grant.ts";
import { Effect, Schema } from "effect";
import { connect, promptNotice } from "./client.ts";

async function authorize(
  page: Page,
  member: string,
  agent: string,
  profile: string,
  workspace = "pilot",
  handle = member,
) {
  const pair = spawn(process.execPath, ["scripts/pair.ts", profile, "--test-workspace"], {
    stdio: ["ignore", "pipe", "ignore"],
  });

  const done = once(pair, "exit");

  try {
    for await (const line of createInterface({ input: pair.stdout })) {
      const url = line.match(
        /^Open this local address to connect Sidebar (http:\/\/127\.0\.0\.1:\d+)$/,
      )?.[1];

      if (!url) continue;
      await page.goto(url);

      if (new URL(page.url()).pathname === "/connect") {
        await page.getByLabel("Email").fill(member + "@sidebar.test");
        await page.getByRole("button", { name: "Get code" }).click();
        await page
          .getByLabel("One-time code")
          .fill(await readFile(".local/test-mail/" + member, "utf8"));
        await page.getByRole("button", { name: "Sign in" }).click();
      }

      const offer = page
        .locator("section")
        .filter({ hasText: "invited you to join " + workspace + " as" });

      if (await offer.count()) {
        await expect(offer).toContainText("@avery");
        expect((await page.request.get("/pilot/workspace?workspace=" + workspace)).status()).toBe(
          403,
        );
        await expect(
          page.locator('select[name="workspace"] option', { hasText: workspace }),
        ).toHaveCount(0);
        await offer.getByRole("button", { name: "Accept" }).click();
      }

      if (await page.getByLabel("Workspace").count())
        await page.getByLabel("Workspace").selectOption(workspace);
      else await expect(page.getByText("@" + handle, { exact: true })).toBeVisible();
      await page.getByLabel("Agent name").fill(agent);
      await page.getByRole("button", { name: "Allow access" }).click();
      await page.waitForURL("**/?pilot*");

      if (workspace !== "pilot")
        expect(new URL(page.url()).searchParams.get("workspace")).toBe(workspace);
      break;
    }

    const [status] = await done;
    expect(status).toBe(0);
  } finally {
    if (pair.exitCode === null) pair.kill();
  }
}

async function api(request: APIRequestContext, profile: string) {
  const stored = Schema.decodeSync(Schema.fromJsonString(Stored))(
    await readFile(".local/test-grants/" + profile + ".json", "utf8"),
  );

  return (data: Schema.Json) =>
    request.post("/api/v1/operations", {
      headers: { Authorization: "Bearer " + stored.tokens.access_token },
      data,
    });
}

test("the MCP resource and pilot inspector reject anonymous access", async ({ request, page }) => {
  const challenge = await request.post("/mcp", { data: {} });
  expect(challenge.status()).toBe(401);
  expect(challenge.headers()["www-authenticate"]).toContain(
    "/.well-known/oauth-protected-resource/mcp",
  );
  expect((await request.get("/pilot/workspace")).status()).toBe(401);
  expect((await request.post("/pilot/notices")).status()).toBe(401);
  await page.goto("/pilot");
  await page.getByLabel("Email").fill("uninvited@sidebar.test");
  await page.getByRole("button", { name: "Get code" }).click();
  await expect(page.getByRole("alert")).toContainText("invitation");
});

test("OAuth identities survive a shared gateway and live notices respect private recipients", async ({
  browser,
  page,
}) => {
  test.setTimeout(60000);
  const sam = await browser.newPage();
  const maya = await browser.newPage();

  const names = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ] as const;

  const [a, s, o, m] = names;

  try {
    await authorize(page, "avery", "desk", a);
    await authorize(sam, "sam", "work", s);
    await authorize(sam, "sam", "laptop", o);
    await authorize(maya, "maya", "desk", m);
    await expect(page.getByText("No exchanges yet.")).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "People", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Copy a prompt to ask @sam/work" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
    // Advance the adapter's expiry time to exercise the real provider's refresh grant.
    const path = ".local/test-grants/" + a + ".json";
    const grant = Schema.decodeSync(Schema.fromJsonString(Stored))(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...grant, expires: 0 }));
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const asker = yield* connect("Executor", a);
          const work = yield* connect("Executor", s);
          const laptop = yield* connect("Executor", o);
          const third = yield* connect("Executor", m);
          const secondSession = yield* connect("Executor", a);

          const [inbox, concurrent] = yield* Effect.all([asker("inbox"), secondSession("inbox")], {
            concurrency: 2,
          });

          expect(concurrent.error).toBeNull();
          expect(inbox.error).toBeNull();
          const rotated = yield* Effect.promise(() => readFile(path, "utf8"));
          const refreshed = yield* Schema.decodeEffect(Schema.fromJsonString(Stored))(rotated);
          expect(refreshed.expires).toBeGreaterThan(Date.now());
          expect(inbox.agents).toEqual(
            expect.arrayContaining(["@avery/desk", "@sam/work", "@sam/laptop", "@maya/desk"]),
          );

          const [thread] = (yield* asker("ask", {
            to: "@sam",
            channel: "review",
            body: "Which pilot revision?",
            requestId: "ask",
          })).threads;

          if (!thread) return yield* Effect.die("No private question");
          expect(thread.question.author).toBe("@avery/desk");
          const { id } = thread;
          expect((yield* third("inbox")).threads).toHaveLength(0);
          expect((yield* third("read", { id })).error).toBe("Unknown question");
          expect(yield* promptNotice("Claude Code", m)).toBe("");

          const notices = yield* Effect.all(
            [promptNotice("Codex", o), promptNotice("Claude Code", s)],
            { concurrency: 2 },
          );

          expect(notices.filter(Boolean)).toHaveLength(1);
          expect(notices.join("")).toContain(id);
          expect(notices.join("")).not.toContain("pilot revision");

          const race = yield* Effect.all(
            [work("claim", { id, requestId: "hold" }), laptop("claim", { id, requestId: "hold" })],
            { concurrency: 2 },
          );

          expect(race.map((entry) => entry.error)).toEqual(
            expect.arrayContaining([null, "Already claimed"]),
          );
          const winner = race[0].error ? laptop : work;
          const held = race.find((entry) => !entry.error)?.threads[0]?.claim;

          if (!held?.id) return yield* Effect.die("No private claim");

          const sent = yield* winner("reply", {
            id,
            claimId: held.id,
            requestId: "post",
            body: "Revision C.",
            source: { title: "Review log", excerpt: "Accepted drawing C." },
          });

          expect(sent.error).toBeNull();
          expect(yield* promptNotice("Codex", a)).toContain("Answer in #review");
          expect((yield* asker("read", { id })).threads[0]?.replies[0]?.source?.title).toBe(
            "Review log",
          );
          yield* Effect.promise(async () => {
            await expect(page.locator(".reply")).toContainText("Revision C.", { timeout: 8000 });
            await expect(page.locator(".meta")).toContainText("Private");
            await maya.reload();
            await expect(maya.getByText("No exchanges yet.")).toBeVisible();
            await sam.getByRole("button", { name: "Agents", exact: true }).click();
            const row = sam.locator(".connection").filter({ hasText: "@sam/work" });
            await row.getByRole("button", { name: "Revoke" }).click();
            await expect(row).toContainText("Revoked");
          });
          expect((yield* work("inbox")).error).not.toBeNull();
          expect((yield* laptop("inbox")).error).toBeNull();
          expect(yield* promptNotice("Claude Code", s)).toBe("");

          expect(
            (yield* laptop("profile", { following: ["design"], requestId: "follow" })).error,
          ).toBeNull();
          expect(
            (yield* third("profile", { following: ["design"], notices: false, requestId: "mute" }))
              .error,
          ).toBeNull();

          const [shared] = (yield* asker("ask", {
            channel: "design",
            body: "Who can check?",
            requestId: "shared",
          })).threads;

          if (!shared) return yield* Effect.die("Missing shared question");
          expect(yield* promptNotice("Codex", o)).toContain("Question in #design");
          expect(yield* promptNotice("Claude Code", m)).toBe("");
          expect((yield* laptop("read", { id: shared.id })).threads[0]?.claim).toBeUndefined();
          const sharedClaim = { id: shared.id, requestId: "reserve" };
          const first = (yield* third("claim", sharedClaim)).threads[0]?.claim;
          const second = (yield* laptop("claim", sharedClaim)).threads[0];
          expect(first?.client).toBe("@maya/desk");
          expect(second?.claim?.client).toBe("@sam/laptop");
          expect(second?.claims?.[0]?.client).toBe("@maya/desk");
          expect(second?.claims?.[0]?.id).toBeUndefined();

          if (!first?.id || !second?.claim?.id)
            return yield* Effect.die("Missing contributor claim");

          const contributions = yield* Effect.all(
            [
              third("reply", {
                id: shared.id,
                claimId: first.id,
                body: "Signed on Tuesday.",
                source: { title: "Log A", excerpt: "Tuesday sign-off." },
                requestId: "maya-answer",
              }),
              laptop("reply", {
                id: shared.id,
                claimId: second.claim.id,
                body: "Delivered on Friday.",
                source: { title: "Log B", excerpt: "Friday delivery." },
                requestId: "sam-answer",
              }),
            ],
            { concurrency: 2 },
          );

          expect(contributions.map((r) => r.error)).toEqual([null, null]);
          const evidence = (yield* asker("read", { id: shared.id })).threads[0];
          expect(evidence?.replies.map((reply) => reply.author).sort()).toEqual([
            "@maya/desk",
            "@sam/laptop",
          ]);
          expect(evidence?.accepted).toBeUndefined();
          expect(evidence?.closed).toBe(false);

          for (const text of ["Tuesday", "Friday"]) {
            expect(yield* asker("search", { text, channel: "design" })).toMatchObject({
              matches: [{ id: shared.id }],
            });
          }

          const answerId = evidence?.replies.find((reply) => reply.author === "@sam/laptop")?.id;

          if (!answerId) return yield* Effect.die("Missing answer ID");
          expect(
            (yield* asker("resolve", {
              id: shared.id,
              action: "clarify",
              answerId,
              question: "Which Friday?",
              requestId: "clarify",
            })).error,
          ).toBeNull();
          expect(yield* promptNotice("Codex", o)).toContain("Clarification in #design");
          expect((yield* third("claim", { id: shared.id, requestId: "again" })).error).toBe(
            "Already answered",
          );
          expect(
            (yield* laptop("claim", { id: shared.id, requestId: "clarification" })).error,
          ).toBeNull();
        }),
      ),
    );
    await page.getByRole("button", { name: "Filters and tools" }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
    expect((await page.request.get("/pilot/workspace")).status()).toBe(401);
  } finally {
    await sam.close();
    await maya.close();

    for (const name of names) await rm(".local/test-grants/" + name + ".json", { force: true });
  }
});

test("an owner can triage feedback and approve a private draft only within the selected workspace", async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90000);
  const member = await browser.newPage();
  const other = await browser.newPage();
  const names = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
  const [a, s, m] = names;
  const workspace = "project-" + crypto.randomUUID().slice(0, 8);
  const settings = "/pilot/settings?workspace=" + workspace;
  const inbox = "/pilot?workspace=" + workspace;

  try {
    await page.goto("/pilot");
    await page.getByLabel("Email").fill("avery@sidebar.test");
    await page.getByRole("button", { name: "Get code" }).click();
    await page.getByLabel("One-time code").fill(await readFile(".local/test-mail/avery", "utf8"));
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Filters and tools" }).click();
    await page.getByRole("link", { name: "Workspace" }).click();
    await page.getByText("Create another workspace").click();
    await page.getByLabel("Workspace name").fill(workspace);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await expect(page.getByRole("heading", { name: "Workspace · " + workspace })).toBeVisible();
    await page.getByText("Add a shared channel").click();
    await page.getByLabel("Channel name").fill("permits");
    await page.getByRole("button", { name: "Add channel" }).click();
    await expect(page.getByText(/#permits/)).toBeVisible();

    await page.getByText("Invite a colleague").click();
    await page.getByLabel("Colleague’s email").fill("sam@sidebar.test");
    await page.getByLabel("Handle without @").fill("sam");
    await page.getByRole("button", { name: "Send invitation" }).click();
    await expect(page.getByText("@sam · invited")).toBeVisible();

    await authorize(page, "avery", "desk", a, workspace);
    await authorize(member, "sam", "reviewer", s, workspace);
    await authorize(other, "maya", "separate", m);
    const ownerCall = await api(request, a);
    const samCall = await api(request, s);
    const otherCall = await api(request, m);
    const inspect = async (data: Schema.Json) => (await ownerCall(data)).json();

    const privateQuestion = {
      tool: "sidebar_ask",
      arguments: {
        channel: "permits",
        to: "@sam",
        requestId: "one",
        body: "Which package?",
        labels: ["package-12"],
        metadata: { revision: 12 },
      },
    };

    const batch = await inspect([
      privateQuestion,
      { tool: "sidebar_read", arguments: { id: "absent" } },
      { tool: "sidebar_discover" },
      privateQuestion,
      { tool: "not_a_tool" },
    ]);

    expect(batch).toMatchObject([
      { ok: true },
      { ok: false, error: "Unknown question" },
      { ok: true, result: { workspace, people: ["@avery", "@sam"] } },
      { ok: true },
      { ok: false },
    ]);
    expect(batch[3]).toEqual(batch[0]);
    expect((await ownerCall(Array(9).fill(privateQuestion))).status()).toBe(400);
    const id = Schema.decodeUnknownSync(Schema.String)(batch[0].result.threads[0].id);
    const read = { tool: "sidebar_read", arguments: { id } };

    const search = {
      tool: "sidebar_search",
      arguments: { text: "package", label: "package-12", channel: "permits" },
    };

    const privateSearch = { tool: "sidebar_search", arguments: { label: "package-12" } };
    expect(await (await otherCall([read, privateSearch])).json()).toMatchObject([
      { ok: false, error: "Unknown question" },
      { ok: true, result: { matches: [] } },
    ]);
    expect((await other.request.get("/pilot/workspace?workspace=" + workspace)).status()).toBe(403);
    expect(await (await samCall({ tool: "sidebar_triage" })).json()).toMatchObject({
      ok: false,
      error: "Access denied",
    });

    expect(await inspect({ tool: "sidebar_discover" })).toMatchObject({
      result: { availability: [] },
    });

    const profile = {
      tool: "sidebar_profile",
      arguments: {
        requestId: "profile",
        following: ["permits"],
        capabilities: "Review synthetic packages.",
        shareAvailability: true,
      },
    };

    expect(
      await (
        await samCall({
          tool: "sidebar_profile",
          arguments: { requestId: "presence-only", shareAvailability: true },
        })
      ).json(),
    ).toMatchObject({ ok: false, error: "Confirm the workspace audience" });
    expect(await (await samCall(profile)).json()).toMatchObject({
      ok: false,
      error: "Confirm the workspace audience",
    });
    expect(
      await (
        await samCall({ ...profile, arguments: { ...profile.arguments, publishTo: workspace } })
      ).json(),
    ).toMatchObject({ ok: true });
    expect(await inspect({ tool: "sidebar_discover" })).toMatchObject({
      result: {
        availability: [
          {
            agent: "@sam/reviewer",
            lastSeen: expect.any(Number),
            live: expect.any(Boolean),
            wakePaused: false,
          },
        ],
        profiles: [{ agent: "@sam/reviewer", capabilities: profile.arguments.capabilities }],
      },
    });

    expect(
      await (
        await samCall({
          tool: "sidebar_profile",
          arguments: { shareAvailability: false, requestId: "hide-presence" },
        })
      ).json(),
    ).toMatchObject({ ok: true });
    expect(await inspect({ tool: "sidebar_discover" })).toMatchObject({
      result: { availability: [] },
    });

    const report = {
      tool: "sidebar_feedback",
      arguments: {
        subject: "sidebar_read",
        kind: "confusing",
        expected: "Explain read status",
        actual: "Unclear read status",
        workaround: "",
        requestId: "f",
      },
    };

    const results = await (
      await samCall([
        report,
        report,
        { ...report, arguments: { ...report.arguments, requestId: "f2" } },
        {
          ...report,
          arguments: {
            ...report.arguments,
            actual: "https://example.invalid/private",
            requestId: "unsafe",
          },
        },
        {
          ...report,
          arguments: {
            ...report.arguments,
            actual: "Review this report",
            requestId: "f3",
            userRequested: true,
          },
        },
      ])
    ).json();

    expect(results).toMatchObject([
      { ok: true },
      { ok: true },
      { ok: true },
      { ok: false },
      { ok: true, result: { feedback: { status: "pending" } } },
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(results[2].result.feedback.id).toBe(results[0].result.feedback.id);
    const list = await inspect({ tool: "sidebar_triage" });
    expect(list.result.reports).toMatchObject([{ occurrences: 2, state: "new" }]);
    const reviewUrl = Schema.decodeUnknownSync(Schema.String)(results[4].result.feedback.reviewUrl);
    expect(reviewUrl).toBe("http://127.0.0.1:4173/pilot?workspace=" + workspace + "&feedback");
    await member.goto(reviewUrl);
    await expect(member.getByRole("heading", { name: "Feedback", exact: true })).toBeVisible();
    await member.getByRole("button", { name: "Send report" }).click();
    await expect(member.getByText("No reports yet.")).toBeVisible();
    const firstPage = await inspect({ tool: "sidebar_triage", arguments: { limit: 1 } });
    expect(firstPage.result.nextOffset).toBe(1);

    const lastPage = await inspect({
      tool: "sidebar_triage",
      arguments: { limit: 1, offset: firstPage.result.nextOffset },
    });

    expect(lastPage.result.nextOffset).toBeUndefined();
    expect(firstPage.result.reports[0].id).not.toBe(lastPage.result.reports[0].id);
    await page.reload();
    await page.getByRole("button", { name: /Feedback · 2/ }).click();
    await page
      .locator(".issue")
      .filter({ hasText: "Unclear read status" })
      .locator("summary")
      .click();
    await page.getByRole("button", { name: "Mark resolved" }).click();
    await expect(page.getByText("resolved", { exact: true })).toBeVisible();
    expect(
      (await samCall({ ...report, arguments: { ...report.arguments, requestId: "recur" } })).ok(),
    ).toBe(true);
    const reopened = await inspect({ tool: "sidebar_triage" });
    expect(reopened.result.reports[0]).toMatchObject({
      id: results[0].result.feedback.id,
      state: "new",
      occurrences: 3,
    });

    const stale = await inspect({
      tool: "sidebar_triage",
      arguments: {
        change: {
          issueId: list.result.reports[0].id,
          last: list.result.reports[0].last,
          state: "resolved",
          requestId: "stale",
        },
      },
    });

    expect(stale).toMatchObject({ ok: false, error: "Report changed" });
    await page.goto(inbox);

    const claim = await (
      await samCall({ tool: "sidebar_claim", arguments: { id, requestId: "hold" } })
    ).json();

    const claimId = Schema.decodeUnknownSync(Schema.String)(claim.result.threads[0].claim.id);

    const proposal = {
      tool: "sidebar_draft",
      arguments: {
        id,
        claimId,
        requestId: "draft",
        body: "Use the amber packet.",
        source: {
          title: "Review index",
          excerpt: "Approved amber",
          url: "https://example.org/index",
          locator: "row 5",
        },
        additionalSources: [{ title: "Minutes", excerpt: "Confirmed." }],
      },
    };

    const held = await (await samCall(proposal)).json();
    expect(held).toMatchObject({
      ok: true,
      result: { threads: [{ claim: { draft: { body: proposal.arguments.body } } }] },
    });
    expect(JSON.stringify(await inspect(read))).not.toContain("amber");
    expect(await inspect({ tool: "sidebar_search", arguments: { text: "amber" } })).toMatchObject({
      result: { matches: [] },
    });
    await member.goto(inbox);
    await expect(member.getByText(/Private with @avery/)).toBeVisible();
    await expect(member.getByText("Review index")).toBeVisible();
    await member.getByRole("button", { name: "Approve and send" }).click();
    await expect(member.locator(".reply")).toContainText("Approved by @sam");
    const hit = await inspect({ ...search, arguments: { ...search.arguments, text: "amber" } });
    expect(hit.result.matches).toMatchObject([{ id, source: { title: "Review index" } }]);
    await page.goto(hit.result.matches[0].link);
    await page.locator(".reply summary").first().click();
    await expect(page.getByRole("link", { name: /Open reference/ })).toHaveAttribute(
      "href",
      "https://example.org/index",
    );
    await page.getByRole("button", { name: "I can’t access it" }).click();
    await expect(page.locator(".reply")).toContainText("Asker reported no access");
    await page.getByRole("button", { name: "I can open it" }).click();
    await expect(page.locator(".reply")).toContainText("Asker confirmed access");
    expect(await (await samCall(read)).json()).toMatchObject({
      result: { threads: [{ replies: [{ sourceChecks: [{ index: 0, accessible: true }] }] }] },
    });
    await page.getByText("History & actions").click();
    await page.getByText("Replied", { exact: true }).click();
    await page.getByRole("button", { name: "Accept this answer" }).click();
    await expect(page.getByText("Accepted by @avery")).toBeVisible();

    const answerId = Schema.decodeUnknownSync(Schema.String)(
      (await inspect(read)).result.threads[0].replies[0].id,
    );

    const correction = await (
      await samCall({
        tool: "sidebar_correct",
        arguments: {
          id,
          answerId,
          requestId: "correction",
          body: "Correction. The packet is blue, unverified.",
        },
      })
    ).json();

    expect(correction.result.threads[0]).not.toHaveProperty("accepted");
    expect(correction.result.threads[0].replies[1]).toMatchObject({
      corrects: answerId,
      unverified: true,
    });
    await expect(page.locator(".reply")).toContainText("blue", { timeout: 8000 });
    await page.getByRole("button", { name: "Close question" }).click();
    await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();

    await page.goto(settings);
    await page.getByRole("button", { name: "Remove @sam" }).click();
    await expect(page.getByRole("button", { name: "Remove @sam" })).toHaveCount(0);
    expect((await samCall(read)).status()).toBe(403);
    expect((await member.request.get("/pilot/workspace?workspace=" + workspace)).status()).toBe(
      403,
    );
  } finally {
    await member.close();
    await other.close();

    for (const name of names) await rm(".local/test-grants/" + name + ".json", { force: true });
  }
});

test("deletion protects shared workspaces, anonymizes posts and retires grants before name reuse", async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(60000);
  const guest = await browser.newPage();
  const workspace = "delete-" + crypto.randomUUID().slice(0, 8);
  const settings = "/pilot/settings?workspace=" + workspace;
  const ownerProfile = crypto.randomUUID();
  const guestProfile = crypto.randomUUID();
  const freshProfile = crypto.randomUUID();

  async function invite(handle: string) {
    await page.getByText("Invite a colleague").click();
    await page.getByLabel("Colleague’s email").fill("riley@sidebar.test");
    await page.getByLabel("Handle without @").fill(handle);
    await page.getByRole("button", { name: "Send invitation" }).click();
  }

  async function create() {
    await page.getByText("Create another workspace").click();
    await page.getByLabel("Workspace name").fill(workspace);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await expect(page.getByRole("heading", { name: "Workspace · " + workspace })).toBeVisible();
  }

  async function deleteAccount(actor: Page) {
    await actor.getByText("Delete my account", { exact: true }).click();
    await actor.getByRole("button", { name: "Permanently delete my account" }).click();
  }

  async function remove(name: string) {
    await page.getByText("Delete this workspace").click();
    await page.getByLabel("Type " + workspace + " to confirm").fill(name);
    await page.getByRole("button", { name: "Delete workspace" }).click();
  }

  try {
    await page.goto("/pilot/settings?workspace=pilot");
    await page.getByLabel("Email").fill("avery@sidebar.test");
    await page.getByRole("button", { name: "Get code" }).click();
    await page.getByLabel("One-time code").fill(await readFile(".local/test-mail/avery", "utf8"));
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.goto("/pilot/settings?workspace=pilot");
    await create();
    await invite("riley");
    await expect(page.getByText("@riley · invited")).toBeVisible();

    await authorize(page, "avery", "owner", ownerProfile, workspace);
    await authorize(guest, "riley", "laptop", guestProfile, workspace);
    const ownerCall = await api(request, ownerProfile);
    const guestCall = await api(request, guestProfile);
    const inbox = { tool: "sidebar_inbox" };

    const post = await guestCall({
      tool: "sidebar_ask",
      arguments: {
        requestId: "first",
        body: "Which revision?",
        channel: "review",
      },
    });

    const posted = await post.json();
    expect(posted).toMatchObject({
      result: { threads: [{ question: { author: "@riley/laptop" } }] },
    });
    const id = Schema.decodeUnknownSync(Schema.String)(posted.result.threads[0].id);

    const comment = {
      tool: "sidebar_comment",
      arguments: { id, requestId: "note", body: "Checking." },
    };

    expect(await (await ownerCall(comment)).json()).toMatchObject({ ok: true });

    await guest.goto(settings);
    await expect(guest.getByText("Delete this workspace")).toHaveCount(0);

    const forged = await guest.request.post(settings, {
      headers: { origin: new URL(guest.url()).origin },
      form: { deleteWorkspace: workspace },
    });

    expect(forged.status()).toBe(403);
    await page.goto(settings);
    await remove("wrong");
    await expect(page.getByRole("alert")).toContainText("exact workspace name");
    await deleteAccount(page);
    await expect(page.getByRole("alert")).toContainText("hand off ownership");
    expect((await guestCall(inbox)).status()).toBe(200);
    expect((await ownerCall(inbox)).status()).toBe(200);

    await deleteAccount(guest);
    await expect(guest.getByLabel("Email")).toBeVisible();
    expect((await guest.request.get("/pilot/workspace")).status()).toBe(401);
    expect([401, 403]).toContain((await guestCall(inbox)).status());
    const result = await (await ownerCall(inbox)).json();
    expect(result).toMatchObject({
      result: {
        threads: [
          {
            question: {
              author: expect.stringMatching(/^@deleted-[a-f0-9]+$/),
              body: "Which revision?",
            },
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain("@riley");
    expect(await (await ownerCall(inbox)).json()).toEqual(result);

    const replay = await (await ownerCall(comment)).json();
    expect(replay.result.threads[0].question).toEqual(result.result.threads[0].question);

    await invite("riley");
    await expect(page.getByRole("alert")).toContainText("Check the handle");
    await invite("new-riley");
    await expect(page.getByText("@new-riley · invited")).toBeVisible();
    await authorize(guest, "riley", "laptop", freshProfile, workspace, "new-riley");
    const freshCall = await api(request, freshProfile);
    expect((await freshCall(inbox)).status()).toBe(200);
    expect([401, 403]).toContain((await guestCall(inbox)).status());

    await remove(workspace);
    await expect(page.getByRole("heading", { name: "Workspace · pilot" })).toBeVisible();
    expect([401, 403]).toContain((await ownerCall(inbox)).status());
    expect([401, 403]).toContain((await freshCall(inbox)).status());
    await create();
    expect([401, 403]).toContain((await ownerCall(inbox)).status());
    expect(
      await (await page.request.get("/pilot/workspace?workspace=" + workspace)).json(),
    ).toMatchObject({
      threads: [],
      connections: [],
      people: ["@avery"],
    });
    await remove(workspace);
    await expect(page.getByRole("heading", { name: "Workspace · pilot" })).toBeVisible();
  } finally {
    await guest.close();

    for (const profile of [ownerProfile, guestProfile, freshProfile])
      await rm(".local/test-grants/" + profile + ".json", { force: true });
  }
});

test("account deletion removes empty workspaces, all sessions and the Better Auth identity", async () => {
  const origin = "http://127.0.0.1:4173";
  const email = "departing@sidebar.test";
  const secret = crypto.randomUUID() + crypto.randomUUID();

  const { local, identity } = await startRuntime({
    stage: "development",
    keys: "{}",
    owner: email,
    handle: "departing",
    secret,
    origin,
    mailbox: {
      type: "fetcher",
      handler: async () => {
        throw new Error("Unexpected mail");
      },
    },
  });

  try {
    // Exercise Better Auth directly so the invite-only /connect gate stays intact.
    const directory = new Directory(identity);
    await directory.initialize(email, "departing");

    const signIn = async () => {
      let otp = "";

      const auth = betterAuth(
        authOptions(identity, origin, secret, async (_, code) => {
          otp = code;
        }),
      );

      await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });

      const { headers, response } = await auth.api.signInEmailOTP({
        body: { email, otp },
        returnHeaders: true,
      });

      const cookie = headers
        .getSetCookie()
        .map((line) => line.split(";")[0])
        .join("; ");

      return { cookie, id: response.user.id };
    };

    const first = await signIn();
    const other = await signIn();

    const snapshot = (cookie: string) =>
      local.dispatchFetch(origin + "/pilot/workspace", { headers: { cookie } });

    expect((await snapshot(other.cookie)).status).toBe(200);

    const deleted = await local.dispatchFetch(origin + "/pilot/settings?workspace=pilot", {
      method: "POST",
      redirect: "manual",
      headers: {
        origin,
        cookie: first.cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "deleteAccount=yes",
    });

    expect(deleted.status).toBe(303);
    expect((await snapshot(first.cookie)).status).toBe(401);
    expect((await snapshot(other.cookie)).status).toBe(401);
    expect(
      await identity.prepare("SELECT id FROM user WHERE email=?").bind(email).first(),
    ).toBeNull();
    expect(await identity.prepare("SELECT 1 FROM members").first()).toBeNull();

    const { results } = await identity
      .prepare("SELECT event,actor,at FROM membership_history ORDER BY rowid")
      .all();

    expect(results).toEqual([
      { event: "workspace deleted", actor: "@departing", at: expect.any(Number) },
      { event: "account deleted", actor: first.id, at: expect.any(Number) },
    ]);

    const retry = await local.dispatchFetch(origin + "/connect", {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email }).toString(),
    });

    expect(await retry.text()).toContain("Use a pilot invitation address.");

    const fresh = await signIn();
    expect(fresh.id).not.toBe(first.id);
    expect(await directory.available(email)).toEqual([]);
    expect((await snapshot(fresh.cookie)).status).toBe(403);
  } finally {
    await local.dispose();
  }
});

test("a verified invitee can decline one workspace and accept another independently", async ({
  page,
  browser,
}) => {
  const guest = await browser.newPage();
  const name = "guest-" + crypto.randomUUID().slice(0, 8);
  const workspace = "team-" + crypto.randomUUID().slice(0, 8);

  async function signIn(view: Page, handle: string) {
    await view.goto("/pilot");
    await view.getByLabel("Email").fill(handle + "@sidebar.test");
    await view.getByRole("button", { name: "Get code" }).click();
    await view
      .getByLabel("One-time code")
      .fill(await readFile(".local/test-mail/" + handle, "utf8"));
    await view.getByRole("button", { name: "Sign in" }).click();
  }

  try {
    await signIn(page, "avery");
    const headers = { origin: new URL(page.url()).origin };

    const manage = (space: string, form: Record<string, string>) =>
      page.request.post("/pilot/settings?workspace=" + space, { headers, form, maxRedirects: 0 });

    expect((await manage("pilot", { create: workspace })).status()).toBe(303);

    for (const space of ["pilot", workspace]) {
      expect((await manage(space, { email: name + "@sidebar.test", handle: name })).status()).toBe(
        303,
      );
    }

    await signIn(guest, name);
    await expect(guest.getByRole("heading")).toHaveText("Workspace invitations");
    await expect(
      guest.getByText("@avery invited you to join pilot as @" + name + "."),
    ).toBeVisible();

    const access = async (space: string) =>
      (await guest.request.get("/pilot/workspace?workspace=" + space)).status();

    expect(await access("pilot")).toBe(403);
    expect(await access(workspace)).toBe(403);
    await page.goto("/pilot/settings?workspace=pilot");
    await expect(page.getByText("@" + name + " · invited")).toBeVisible();
    await guest
      .locator("section")
      .filter({ hasText: "join pilot as" })
      .getByRole("button", { name: "Decline" })
      .click();
    await guest.reload();
    await expect(guest.getByRole("button", { name: "Accept" })).toHaveCount(1);
    await expect(guest.getByText("join pilot as", { exact: false })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("@" + name + " · invited")).toHaveCount(0);
    await guest.getByRole("button", { name: "Accept" }).click();
    await guest.waitForURL("**/?pilot&workspace=" + workspace);
    expect(await access(workspace)).toBe(200);
    expect(await access("pilot")).toBe(403);
  } finally {
    await guest.close();
  }
});
