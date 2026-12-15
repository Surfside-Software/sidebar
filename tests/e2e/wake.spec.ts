import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { randomBytes } from "node:crypto";
import { WakeAction, WakeResult, type PolicySummary } from "../../src/wake.ts";
import { installation, type Actor } from "./installation.ts";

const policy: PolicySummary = {
  senders: ["@avery"],
  channels: ["review"],
  topics: ["revision"],
  hours: { zone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "24:00" },
  limits: { seconds: 60, runsPerDay: 5, concurrency: 1, perRunCents: 3, dailyCents: 6 },
  lookbackHours: 24,
  sources: 1,
  engine: "acp",
  fingerprint: randomBytes(32).toString("hex"),
};

const key = () => randomBytes(32).toString("hex");
const decode = Schema.decodeSync(Schema.fromJsonString(WakeResult));
const action = WakeAction.cases;

function companion(actor: Actor) {
  const token = key();
  const post = (input: WakeAction) => actor.post("/api/v1/wake", JSON.stringify(input));

  const send = async (input: WakeAction) => {
    const response = await post(input);
    expect(response.status).toBe(200);

    return decode(await response.text());
  };

  const reserve = action.Reserve.make({ key: token });

  return {
    actor,
    post,
    send,
    token,
    reserve,
    async propose() {
      const result = await send(action.Enroll.make({ key: token, policy }));

      if (!WakeResult.guards.State(result) || !result.status) throw new Error("Missing proposal");
      expect(result.status.state).toBe("pending");
      expect((await post(reserve)).status).toBe(403);
      expect((await post(action.Resume.make({ key: token }))).status).toBe(403);

      return result.status.id;
    },
  };
}

test("competing machines reserve once, cannot reuse begin, and only a person can publish the draft", async ({
  browser,
}) => {
  test.setTimeout(60000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "sender");
    await owner.invite("sam");
    const a = companion(await pilot.pair("sam", "first"));
    const b = companion(await pilot.pair("sam", "second", a.actor.page));
    const first = await a.propose();
    const second = await b.propose();
    const page = a.actor.page;
    await page.goto(pilot.origin + "/pilot");
    await page.getByRole("button", { name: "Filters and tools" }).click();
    await page.getByRole("button", { name: "Connections" }).click();
    const row = page.locator("section.connection").filter({ hasText: "@sam/first" });
    await expect(row).toContainText(policy.fingerprint.slice(0, 12));
    await row.getByRole("button", { name: "Approve wake" }).click();
    await expect(row.getByRole("button", { name: "Pause wake" })).toBeVisible();
    await b.actor.manage({ agent: "@sam/second", policyId: second, wake: "approve" });
    expect((await b.post(action.Status.make({ key: a.token }))).status).toBe(403);
    const ask = { to: "@sam", channel: "review", body: "Which revision?", requestId: "lock" };
    await owner.call("post", { ...ask, requestId: "post" });
    await owner.call("ask", { ...ask, requestId: "other", body: "Not a match" });
    expect(await a.send(a.reserve)).toMatchObject({ reason: "Topic did not match" });
    const thread = (await owner.call("ask", ask)).threads[0];

    if (!thread) throw new Error("Missing question");
    const claims = await Promise.all([a.send(a.reserve), b.send(b.reserve)]);
    const winner = claims.findIndex(WakeResult.guards.Reserved);
    const claim = claims[winner];

    if (!claim || !WakeResult.guards.Reserved(claim)) throw new Error("Expected one reservation");
    expect(claims.filter(WakeResult.guards.Reserved)).toHaveLength(1);
    expect(claim.id).toBe(thread.id);
    const host = winner === 0 ? a : b;
    const handle = { key: host.token, id: claim.id, claimId: claim.claimId };
    const begin = action.Begin.make(handle);
    expect(WakeResult.guards.Live(await host.send(begin))).toBe(true);
    expect((await host.post(begin)).status).toBe(409);
    expect((await owner.call("read", { id: thread.id })).threads[0]?.claim?.id).toBeUndefined();

    const finish = action.Finish.make({
      ...handle,
      body: "Revision C.",
      source: { title: "Log", excerpt: "C" },
      additionalSources: [],
    });

    const draft = await host.send(finish);

    if (!WakeResult.guards.Drafted(draft)) throw new Error("Missing draft");
    expect(await host.send(finish)).toEqual(draft);
    expect((await host.post({ ...finish, body: "Changed" })).status).toBe(409);
    const privateView = (await owner.call("read", { id: thread.id })).threads[0];
    expect(privateView?.claim?.draft).toBeUndefined();
    expect(privateView?.replies).toHaveLength(0);
    await host.actor.manage({ id: thread.id, decision: "approve", draftId: draft.draftId });
    expect((await owner.call("read", { id: thread.id })).threads[0]?.replies).toMatchObject([
      { body: "Revision C.", approvedBy: "@sam" },
    ]);
    expect(WakeResult.guards.Idle(await a.send(a.reserve))).toBe(true);

    await owner.call("ask", { ...ask, requestId: "pause" });
    const pending = await a.send(a.reserve);

    if (!WakeResult.guards.Reserved(pending)) throw new Error("Missing second reservation");
    const next = { key: a.token, id: pending.id, claimId: pending.claimId };
    await a.send(action.Begin.make(next));
    await a.actor.manage({ agent: "@sam/first", policyId: first, wake: "pause" });
    expect((await a.post(action.Check.make(next))).status).toBe(403);
    expect((await a.actor.call("read", { id: pending.id })).threads[0]?.claim).toBeUndefined();
    await a.send(action.Resume.make({ key: a.token }));
    expect((await a.post(action.Check.make(next))).status).toBe(409);
    expect(await b.send(b.reserve)).toMatchObject({ reason: "Daily spend limit" });
    await a.actor.manage({ agent: "@sam/first", policyId: first, wake: "disable" });
    expect((await a.post(action.Resume.make({ key: a.token }))).status).toBe(403);
  } finally {
    await pilot.close();
  }
});

test("a live work prompt suppresses wake and revocation interrupts a running claim", async ({
  browser,
}) => {
  test.setTimeout(60000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "sender");
    await owner.invite("sam");
    const a = companion(await pilot.pair("sam", "first"));
    const b = await pilot.pair("sam", "second", a.actor.page);
    const id = await a.propose();
    await a.actor.manage({ agent: "@sam/first", policyId: id, wake: "approve" });
    const ask = { to: "@sam", channel: "review", body: "Which revision?", requestId: "live" };
    await owner.call("ask", ask);
    expect((await b.post("/api/v1/presence", "")).status).toBe(204);
    expect(await a.send(a.reserve)).toMatchObject({ reason: "Active work session" });
    // Presence does not lease a notice. The prompt still receives it once.
    expect(await (await b.post("/pilot/notices", "")).json()).toHaveLength(1);
    expect(await (await b.post("/pilot/notices", "")).json()).toHaveLength(0);
    expect(await a.send(a.reserve)).toMatchObject({ reason: "Active work session" });
    await owner.call("ask", { ...ask, to: "@sam/first", requestId: "exclusive" });
    const claim = await a.send(a.reserve);

    if (!WakeResult.guards.Reserved(claim)) throw new Error("Missing reservation");
    const handle = { key: a.token, id: claim.id, claimId: claim.claimId };
    await a.send(action.Begin.make(handle));
    await pilot.restart();
    expect((await a.post(action.Begin.make(handle))).status).toBe(409);
    await b.manage({ client: "@sam/first", enabled: false });
    expect((await a.post(action.Check.make(handle))).status).toBe(403);
    expect((await b.call("read", { id: claim.id })).threads[0]?.claim).toBeUndefined();
  } finally {
    await pilot.close();
  }
});

test("a pre-inference reservation expires for another machine without charging a run", async ({
  browser,
}) => {
  test.setTimeout(45000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "sender");
    await owner.invite("sam");
    const a = companion(await pilot.pair("sam", "first"));
    const b = companion(await pilot.pair("sam", "second", a.actor.page));
    const first = await a.propose();
    const second = await b.propose();
    await a.actor.manage({ agent: "@sam/first", policyId: first, wake: "approve" });
    await b.actor.manage({ agent: "@sam/second", policyId: second, wake: "approve" });
    await owner.call("ask", {
      requestId: "lost",
      to: "@sam",
      channel: "review",
      body: "Which revision?",
    });
    const stale = await a.send(a.reserve);

    if (!WakeResult.guards.Reserved(stale)) throw new Error("Missing reservation");
    expect(await b.send(b.reserve)).toMatchObject({ reason: "Concurrency limit" });
    await pilot.restart();
    await expect
      .poll(
        async () => {
          const state = await b.send(action.Status.make({ key: b.token }));

          return WakeResult.guards.State(state) ? state.status?.active : null;
        },
        { timeout: 23000, intervals: [1000, 3000, 4000] },
      )
      .toBe(0);
    const status = await b.send(action.Status.make({ key: b.token }));
    expect(status).toMatchObject({ status: { runs: 0, cents: 0 } });
    const next = await b.send(b.reserve);

    if (!WakeResult.guards.Reserved(next)) throw new Error("Failed to recover a reservation");
    expect(next.id).toBe(stale.id);
    expect(next.claimId === stale.claimId).toBe(false);
    const old = action.Begin.make({ key: a.token, id: stale.id, claimId: stale.claimId });
    expect((await a.post(old)).status).toBe(409);
  } finally {
    await pilot.close();
  }
});
