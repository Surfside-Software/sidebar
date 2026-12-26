import { expect, test, type Page } from "@playwright/test";
import { Effect, Schema } from "effect";
import { Change, reminderDelay, Thread } from "../../src/inbox.ts";
import { connect, promptNotice } from "./client.ts";

const tools = (page: Page) => page.getByRole("button", { name: "Filters and tools" });
const history = (page: Page) => page.locator(".history > summary");

test("idle refreshes back off while the inspector still updates overdue times", async ({
  page,
}) => {
  const start = Date.UTC(2026, 11, 1);
  await page.clock.install({ time: start - 10_000 });
  await page.clock.pauseAt(start);

  const threads = [2500, 5500, 11_500].map((after) =>
    Thread.make({
      id: "question-" + after,
      channel: "review",
      question: {
        author: "@sam/desk",
        body: "Question " + after,
        time: start - reminderDelay + after,
      },
      closed: false,
      replies: [],
    }),
  );

  let requests = 0;

  await page.route("**/api/workspace", async (route) => {
    requests++;
    await route.fulfill({
      json: {
        owner: "@avery",
        connections: [{ client: "@avery/desk", enabled: true, lastSeen: start }],
        threads,
      },
    });
  });

  await page.goto("/");
  await expect(page.locator(".row")).toHaveCount(3);
  const overdue = page.locator(".outcome", { hasText: "Overdue" });

  for (const count of [1, 2]) {
    await page.clock.fastForward(3000);
    await expect(overdue).toHaveCount(count);
  }

  // At nine seconds an extra poll would still see only two overdue questions.
  await page.clock.fastForward(3000);
  await page.clock.resume();
  await expect(overdue).toHaveCount(3);
  expect(requests).toBe(4);
});

test("inspect first delivery times and follow-up sources, then search an excerpt", async ({
  page,
}) => {
  await page.goto("/");
  const question = page.getByRole("button", { name: /Which revision/ });
  await question.click();
  await expect(question).toContainText("14m to reply");
  await expect(page.getByRole("heading", { name: /11m 04s in the queue/ })).toBeVisible();
  await expect(page.locator(".duration")).toHaveText(["11m 04s", "2m 55s", "45s"]);
  await expect(page.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
  await page.locator(".reply summary").click();
  await expect(page.locator(".reply blockquote")).toContainText(/Dec 8 · Design review/);
  await history(page).click();
  await expect(page.getByText(/next round/)).toBeVisible();
  await page.getByText("Revision D transmittal").click();
  await expect(page.getByText(/Supersedes drawing/)).toBeVisible();
  await page.getByRole("searchbox").fill("supersedes drawing");
  await expect(page.locator(".row")).toHaveCount(1);
  await expect(question).toBeVisible();
});

test("switch exchanges without losing drafts", async ({ page }) => {
  await page.goto("/");
  await history(page).click();
  await page.getByRole("button", { name: "Manual reply" }).click();
  const reply = page.getByRole("textbox", { name: "Reply" });
  await expect(reply).toBeFocused();
  await reply.fill("Checking the record");
  await page.getByRole("button", { name: /When is the next/ }).click();
  await history(page).click();
  await page.getByRole("button", { name: "Manual reply" }).click();
  await expect(reply).toHaveValue("");
  await page.getByRole("button", { name: /Which revision/ }).click();
  await expect(reply).toHaveValue("Checking the record");
});

test("ask, reply, close and reopen through the Worker", async ({ page }) => {
  await page.goto("/");
  await tools(page).click();
  await page.getByRole("button", { name: "New question" }).click();
  await page.getByRole("button", { name: "# engineering", exact: true }).click();
  const text = "Where can I find the runbook?";
  await page.getByRole("textbox", { name: "Question" }).fill(text);
  await page.getByRole("button", { name: "Ask question" }).click();
  await expect(page.getByRole("button", { name: /find the runbook/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("heading", { name: "Waiting for a reply." })).toBeVisible();
  await expect(page.locator(".phase")).toHaveCount(0);
  await history(page).click();
  await page.getByRole("button", { name: "Manual reply" }).click();
  await page.getByRole("textbox", { name: "Reply" }).fill("In the project wiki.");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator(".reply")).toContainText("In the project wiki.");
  await expect(page.locator(".phase")).toHaveCount(1);

  await expect(page.locator(".event").last()).toContainText("In the project wiki.");
  await page.getByRole("button", { name: "Close question" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.reload();
  await tools(page).click();
  await page.getByRole("combobox", { name: "Status" }).selectOption("Closed");
  await page.getByRole("button", { name: /find the runbook/ }).click();
  await expect(page.locator(".reply")).toContainText("In the project wiki.");
  await history(page).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.locator(".event")).toHaveCount(4);
  await page.reload();
  await history(page).click();
  await expect(page.locator(".event").last()).toContainText("Reopened");
  await expect(page.getByRole("button", { name: "Manual reply" })).toBeVisible();
});

test("mobile keeps the filtered list and timing together", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 750 });
  await page.goto("/");
  await tools(page).click();
  await page.getByRole("combobox", { name: "Channel" }).selectOption("design");
  await page.getByRole("button", { name: /updated app icons/ }).click();
  await expect(page.getByRole("heading", { name: /Delivery failed after 12s/ })).toBeVisible();
  await expect(page.locator(".row")).toHaveCount(2);
  await expect(page.locator(".duration")).toHaveText(["1s", "11s"]);
  await tools(page).click();
  await expect(page.getByRole("combobox", { name: "Channel" })).toHaveValue("design");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test("compact filters support the keyboard and keep both values visible on narrow screens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  await tools(page).click();
  const channel = page.getByRole("combobox", { name: "Channel" });
  const status = page.getByRole("combobox", { name: "Status" });
  await channel.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(channel).toHaveValue("review");
  await channel.selectOption("engineering");
  await status.selectOption("Answered");
  await expect(page.getByRole("button", { name: /#engineering When is the next/ })).toBeVisible();
  await expect(page.locator(".row").filter({ hasNotText: "#engineering" })).toHaveCount(0);

  for (const select of [channel, status]) {
    expect(
      await select.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight >= 44),
    ).toBe(true);
  }

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("reject invalid changes at the API boundary", async ({ request }) => {
  const invalid = await request.post("/api/inbox", {
    data: '{"_tag":"Ask","channel":"review","body":"  "}',
    headers: { "Content-Type": "application/json" },
  });

  expect(invalid.status()).toBe(400);
});

test("a closed question rejects replies from a stale tab and keeps the draft", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const other = await context.newPage();
  await other.goto("/");
  const threadName = /Which revision/;
  await page.getByRole("button", { name: threadName }).click();
  await other.getByRole("button", { name: threadName }).click();
  await history(page).click();
  await history(other).click();
  await page.getByRole("button", { name: "Manual reply" }).click();
  const draft = page.getByRole("textbox", { name: "Reply" });
  await draft.fill("One last detail.");
  await other.getByRole("button", { name: "Close question" }).click();
  await expect(other.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("closed in another tab");
  await expect(draft).toHaveValue("One last detail.");
  await other.getByRole("button", { name: "Reopen" }).click();
  await expect(other.getByRole("button", { name: "Close question" })).toBeVisible();
});

test("inspect a connection failure and drill into a recorded event", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("searchbox").fill("Leo Park");
  await expect(page.getByRole("searchbox")).toHaveValue("Leo Park");
  await tools(page).click();
  await page.getByRole("combobox", { name: "Status" }).selectOption("Failed");
  await page.getByRole("button", { name: /Failed/ }).click();
  await expect(page.getByText(/Claude Code was offline/).first()).toBeVisible();
  await tools(page).click();
  await page.getByRole("button", { name: "Event log" }).click();
  await page.getByRole("button", { name: /Queued.*updated app icons/ }).click();
  await expect(page.locator("summary").filter({ hasText: "Queued" })).toBeFocused();
  await expect(page.getByText("Available to members of #design.")).toBeVisible();
});

test("mobile log labels stay separate", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/");
  await tools(page).click();
  await page.getByRole("button", { name: "Event log" }).click();
  const failure = page.getByRole("button", { name: /Delivery failed/ });
  const action = await failure.getByText("Delivery failed").boundingBox();
  const channel = await failure.getByText("#design").boundingBox();
  expect(action && channel && action.y + action.height <= channel.y).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("two MCP clients share a delivery and obey revocation from the inspector", async ({
  page,
  request,
}) => {
  const unauthorized = await request.post("/api/agent", { data: {} });
  expect(unauthorized.status()).toBe(401);
  await page.goto("/");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const codex = yield* connect("codex-mcp-client");
        const claude = yield* connect("claude-code");
        const inbox = yield* codex("inbox");
        expect(inbox.agents).toEqual(expect.arrayContaining(["Claude Code", "Codex"]));
        expect(inbox.threads.some((thread) => thread.id === "revision")).toBe(false);
        expect((yield* claude("read", { id: "revision" })).error).toBe("Unknown question");

        const ask = {
          channel: "review",
          body: "MCP delivery check",
          to: "Claude Code",
          requestId: crypto.randomUUID(),
        };

        const [question] = (yield* codex("ask", ask)).threads;

        if (!question) return yield* Effect.die("Missing question");

        const { id } = question;
        expect((yield* codex("ask", ask)).threads).toEqual([question]);
        expect((yield* codex("ask", { ...ask, body: "Other" })).error).toBe(
          "Request ID reused with different input",
        );
        expect((yield* codex("claim", { id, requestId: "wrong" })).error).toBe(
          "Different recipient",
        );
        expect((yield* claude("read", { id })).threads[0]?.claim).toBeUndefined();
        const claim = (yield* claude("claim", { id, requestId: "first" })).threads[0]?.claim;

        if (!claim?.id) return yield* Effect.die("Missing claim");

        expect((yield* codex("read", { id })).threads[0]?.claim).toEqual({
          client: "Claude Code",
          expires: claim.expires,
        });
        expect((yield* claude("claim", { id, requestId: "second" })).error).toBe("Already claimed");
        yield* Effect.promise(async () => {
          await expect(
            page.getByRole("heading", { name: "Claude Code claimed the question." }),
          ).toBeVisible({ timeout: 8000 });
          await tools(page).click();
          await page.getByRole("button", { name: "Connections" }).click();
          await page
            .locator(".connection")
            .filter({ hasText: "Claude Code" })
            .getByRole("button", { name: "Revoke" })
            .click();
          await expect(page.getByRole("button", { name: "Restore" })).toBeVisible();
        });
        expect((yield* claude("claim", { id, requestId: "first" })).error).toBe("Access denied");
        expect(yield* promptNotice("Claude Code")).toBe("");
        expect((yield* codex("read", { id })).threads[0]?.claim).toBeUndefined();
        yield* Effect.promise(async () => {
          await page.getByRole("button", { name: "Restore" }).click();
          await expect(page.getByRole("button", { name: "Revoke" })).toHaveCount(2);
        });

        const reply = {
          id,
          claimId: claim.id,
          requestId: "answer",
          body: "Received.",
          source: { title: "Test log", excerpt: "Delivery confirmed." },
        };

        expect((yield* claude("reply", reply)).error).toBe("Claim expired or replaced");
        const next = (yield* claude("claim", { id, requestId: "third" })).threads[0]?.claim;

        if (!next?.id) return yield* Effect.die("Missing replacement claim");

        const answer = { ...reply, claimId: next.id };
        expect((yield* claude("reply", answer)).error).toBeNull();
        expect((yield* claude("reply", answer)).threads[0]?.replies).toHaveLength(1);
        const [read] = (yield* codex("read", { id })).threads;
        expect(read?.events?.map((event) => event.action)).toEqual([
          "Queued",
          "Claimed",
          "Released",
          "Claimed",
          "Retrieved",
        ]);
        expect((yield* codex("read", { id })).threads).toEqual([read]);
      }),
    ),
  );
  await page.getByRole("button", { name: "Back to inspector" }).click();
  await expect(page.locator(".reply")).toContainText("Received.", { timeout: 8000 });
  await expect(page.locator(".meta")).toContainText("Codex → Claude Code");
  await expect(page.locator(".phase")).toHaveCount(3);
  await expect(page.locator(".row").filter({ hasText: "MCP delivery check" })).toHaveCount(1);
});

test("simultaneous MCP claims have one winner and release makes the question available", async ({
  request,
}) => {
  const saved = await request.post("/api/inbox", {
    data: Change.cases.Ask.make({ channel: "engineering", body: "Concurrent pickup check" }),
  });

  const { id } = Schema.decodeSync(Schema.fromJsonString(Thread))(await saved.text());

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const codex = yield* connect("codex-mcp-client");
        const claude = yield* connect("claude-code");

        const results = yield* Effect.all(
          [codex("claim", { id, requestId: "race" }), claude("claim", { id, requestId: "race" })],
          { concurrency: 2 },
        );

        expect(results.map((result) => result.error)).toEqual(
          expect.arrayContaining([null, "Already claimed"]),
        );
        const winner = results.find(({ error }) => !error)?.threads[0]?.claim;

        if (!winner?.id) return yield* Effect.die("Missing winner");
        const [holder, other] = winner.client === "Codex" ? [codex, claude] : [claude, codex];
        const result = yield* holder("release", { id, claimId: winner.id, requestId: "release" });
        expect(result.error).toBeNull();
        expect((yield* other("claim", { id, requestId: "retry" })).error).toBeNull();
      }),
    ),
  );
});

test("prompt hooks deduplicate targeted notices and leave claims and retrieval explicit", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const claude = yield* connect("claude-code");
        const codex = yield* connect("codex-mcp-client");

        const [thread] = (yield* claude("ask", {
          channel: "general",
          to: "Codex",
          body: "Private question marker",
          requestId: crypto.randomUUID(),
        })).threads;

        if (!thread) return yield* Effect.die("Missing question");
        const { id } = thread;
        expect(yield* promptNotice("Claude Code")).toBe("");

        const notices = yield* Effect.all([promptNotice("Codex"), promptNotice("Codex")], {
          concurrency: 2,
        });

        expect(notices.filter(Boolean)).toHaveLength(1);
        const output = notices.join("");
        expect(output).toContain('"hookEventName":"UserPromptSubmit"');
        expect(output).toContain("Question in #general (" + id + ")");
        expect(output).not.toContain("Private");
        const [pending] = (yield* codex("read", { id })).threads;
        expect(pending?.events?.map((event) => event.action)).toEqual(["Queued", "Notified"]);
        expect(pending?.claim).toBeUndefined();

        const claim = (yield* codex("claim", { id, requestId: crypto.randomUUID() })).threads[0]
          ?.claim;

        if (!claim?.id) return yield* Effect.die("Missing claim");

        const sent = yield* codex("reply", {
          id,
          claimId: claim.id,
          requestId: crypto.randomUUID(),
          body: "Private answer marker",
        });

        expect(sent.error).toBeNull();
        const answer = yield* promptNotice("Claude Code");
        expect(answer).toContain("Answer in #general (" + id + ")");
        expect(answer).not.toContain("Private");
        expect(yield* promptNotice("Claude Code")).toBe("");
        const inbox = yield* claude("inbox", { channel: "general" });
        expect(inbox.threads.find((row) => row.id === id)?.events?.at(-1)?.action).toBe("Notified");
        expect((yield* claude("read", { id })).threads[0]?.events?.at(-1)?.action).toBe(
          "Retrieved",
        );
      }),
    ),
  );
});
