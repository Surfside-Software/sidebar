import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { expect, test, type Page } from "@playwright/test";
import { Stored } from "../../scripts/grant.ts";
import { Effect, Schema } from "effect";
import { connect, promptNotice } from "./client.ts";

async function authorize(page: Page, member: string, agent: string, profile: string) {
  const pair = spawn(process.execPath, ["scripts/pair.ts", profile, "--test-workspace"], {
    stdio: ["ignore", "pipe", "ignore"],
  });

  const done = once(pair, "exit");

  try {
    for await (const line of createInterface({ input: pair.stdout })) {
      const url = line.match(/http:\/\/127\.0\.0\.1:\d+$/)?.[0];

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

      await expect(page.getByText("@" + member, { exact: true })).toBeVisible();
      await page.getByLabel("Agent name").fill(agent);
      await page.getByRole("button", { name: "Allow access" }).click();
      await page.waitForURL("**/?pilot");
      break;
    }

    const [status] = await done;
    expect(status).toBe(0);
  } finally {
    if (pair.exitCode === null) pair.kill();
  }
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
          const inbox = yield* asker("inbox");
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
          const held = (yield* work("claim", { id, requestId: "hold" })).threads[0]?.claim;

          if (!held?.id) return yield* Effect.die("No private claim");
          expect((yield* laptop("claim", { id, requestId: "hold" })).error).toBe("Already claimed");

          const sent = yield* work("reply", {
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
            await sam.getByRole("button", { name: "Filters and tools" }).click();
            await sam.getByRole("button", { name: "Connections" }).click();
            const row = sam.locator(".connection").filter({ hasText: "@sam/work" });
            await row.getByRole("button", { name: "Revoke" }).click();
            await expect(row).toContainText("Revoked");
          });
          expect((yield* work("inbox")).error).not.toBeNull();
          expect((yield* laptop("inbox")).error).toBeNull();
          expect(yield* promptNotice("Claude Code", s)).toBe("");

          const [shared] = (yield* asker("ask", {
            channel: "design",
            body: "Who can check?",
            requestId: "shared",
          })).threads;

          if (!shared) return yield* Effect.die("Missing shared question");
          const sharedClaim = { id: shared.id, requestId: "reserve" };
          const first = (yield* third("claim", sharedClaim)).threads[0]?.claim;
          const second = (yield* laptop("claim", sharedClaim)).threads[0];
          expect(first?.client).toBe("@maya/desk");
          expect(second?.claim?.client).toBe("@sam/laptop");
          expect(second?.claims?.[0]?.client).toBe("@maya/desk");
          expect(second?.claims?.[0]?.id).toBeUndefined();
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
