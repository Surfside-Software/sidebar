import { expect, test } from "@playwright/test";

test("read a source, search the excerpt and keep per-thread drafts", async ({ page }) => {
  await page.goto("/");
  const question = page.getByRole("button", { name: /Which revision/ });
  await question.click();
  await expect(page.getByText("Opening your inbox…")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(
    page.viewportSize()?.height,
  );
  await page.getByText("Review log · Row 18").click();
  await expect(page.getByText(/Dec 8 · Design review/)).toBeVisible();
  const reply = page.getByRole("textbox", { name: "Reply" });
  await reply.fill("Checking the record");
  await page.getByRole("button", { name: /When is the next/ }).click();
  await expect(reply).toHaveValue("");
  await question.click();
  await expect(reply).toHaveValue("Checking the record");
  await page.getByRole("searchbox").fill("supersedes drawing");
  await expect(page.locator(".row")).toHaveCount(1);
  await expect(question).toBeVisible();
});

test("ask, reply, close and reopen through the Worker", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New question" }).click();
  await page.getByRole("button", { name: "# engineering", exact: true }).click();
  const text = "Where can I find the runbook?";
  await page.getByRole("textbox", { name: "Question" }).fill(text);
  await page.getByRole("button", { name: "Ask question" }).click();
  await expect(page.getByRole("heading", { name: text })).toBeVisible();
  await page.getByRole("textbox", { name: "Reply" }).fill("In the project wiki.");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.getByText("In the project wiki.")).toBeVisible();
  await page.getByRole("button", { name: "Close question" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /Closed \d/ }).click();
  await page.getByRole("button", { name: /find the runbook/ }).click();
  await expect(page.getByText("In the project wiki.")).toBeVisible();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
});

test("mobile layout opens a thread and returns to the filtered list", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 750 });
  await page.goto("/");
  await page.getByRole("button", { name: "design", exact: true }).click();
  await page.getByRole("button", { name: /updated app icons/ }).click();
  await expect(page.getByRole("heading", { name: /updated app icons/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Reply" })).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).click();
  await expect(page.getByRole("heading", { name: "# design" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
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
