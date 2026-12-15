import { expect, test } from "@playwright/test";
import { responder, example } from "./companion.ts";
import { installation } from "./installation.ts";

test("a local model produces a cited private draft and only a human can share it", async ({
  browser,
}) => {
  const port = Number(process.env.SIDEBAR_TEST_MODEL_PORT);
  test.skip(!port, "Opt in using an isolated, trusted local model with synthetic data.");
  test.setTimeout(150000);
  const pilot = await installation(browser);
  const adapter = process.env.SIDEBAR_TEST_ADAPTER ?? "local";
  const image = adapter === "local" ? undefined : process.env.SIDEBAR_TEST_RUNNER;

  try {
    const a = await pilot.pair("avery", "sender");
    await a.invite("sam");
    const b = await pilot.pair("sam", "desk");
    const host = await responder(pilot, b, "@sam/desk", port, adapter, image, 105);

    const question = (
      await a.call("ask", {
        channel: "review",
        to: "@sam",
        body: "Which revision was approved on Monday?",
        requestId: "trial",
      })
    ).threads[0];

    if (!question) throw new Error("Question missing");
    const id = question.id;
    expect(await host.enable()).toMatchObject({ state: "pending" });
    expect(await host.once()).toMatchObject({ drafts: 0 });
    await host.approve();
    const result = await host.once();
    expect(result.drafts, JSON.stringify(result.reason)).toBe(1);
    expect(await host.once()).toMatchObject({ drafts: 0 });
    const pending = (await a.call("read", { id })).threads[0];
    expect(pending?.replies.length).toBe(0);
    expect(pending?.claim?.draft === undefined).toBe(true);
    const draft = (await b.call("read", { id })).threads[0]?.claim?.draft;

    if (!draft?.id || !draft.source?.excerpt) throw new Error("Expected a draft with an excerpt");
    expect(example.includes(draft.source.excerpt)).toBe(true);
    expect(draft.source.title).toBe("Revision log");
    expect(/\bC\b/.test(draft.body)).toBe(true);
    await b.manage({ id, decision: "approve", draftId: draft.id });
    const replies = (await a.call("read", { id })).threads[0]?.replies;
    expect(replies?.length).toBe(1);
    expect(replies?.[0]?.approvedBy).toBe("@sam");
    expect(replies?.[0]?.body === draft.body).toBe(true);
  } finally {
    await pilot.close();
  }
});
