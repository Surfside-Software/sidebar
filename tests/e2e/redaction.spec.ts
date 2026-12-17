import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { authorization } from "../../src/operator.ts";
import { installation } from "./installation.ts";

const removed = "[Removed by Sidebar]";
const path = "/operator/redact";

test("only the operator can remove and restore a post across reads, search and retries", async ({
  browser,
}) => {
  const pilot = await installation(browser);

  try {
    const asker = await pilot.pair("avery", "sender");
    await asker.invite("sam");
    const sam = await pilot.pair("sam", "desk");
    const ask = { channel: "review", body: "Which release?", requestId: "question" };
    const id = (await asker.call("ask", ask)).threads[0]?.id ?? "";
    const claim = await sam.call("claim", { id, requestId: "claim" });

    const reply = {
      id,
      claimId: claim.threads[0]?.claim?.id ?? "",
      requestId: "reply",
      body: "Restricted answer",
      source: { title: "Restricted title", excerpt: "Restricted excerpt", locator: "p. 3" },
      additionalSources: [{ title: "Restricted appendix", excerpt: "Restricted note" }],
    };

    const original = await sam.call("reply", reply);
    const message = original.threads[0]?.replies[0]?.id ?? "";
    const comment = { id, requestId: "comment", body: "Thanks" };
    const followup = await asker.call("comment", comment);
    const read = async () => (await asker.call("read", { id })).threads[0];
    const search = async (text: string) => (await asker.call("search", { text })).matches;
    const secret = pilot.operatorSecret;

    const command = {
      action: "redact",
      reason: "copyright",
      instance: "pilot",
      thread: id,
      message,
      timestamp: Date.now(),
      nonce: crypto.randomUUID(),
    };

    const body = JSON.stringify(command);
    const expired = JSON.stringify({ ...command, timestamp: Date.now() - 301_000 });

    const send = async (data: string, token = authorization(secret, data)) =>
      (
        await fetch(pilot.origin + path, {
          method: "POST",
          headers: { authorization: token },
          body: data,
        })
      ).status;

    expect((await fetch(pilot.origin + path, { method: "POST", body })).status).toBe(401);
    expect((await sam.post(path, body)).status).toBe(401);
    expect(await send(expired)).toBe(401);
    expect(await send(body.replace("copyright", "spam"), authorization(secret, body))).toBe(401);
    expect(await send(body)).toBe(204);
    expect(await send(body)).toBe(401);
    const fresh = () => ({ ...command, nonce: crypto.randomUUID(), timestamp: Date.now() });
    expect(await send(JSON.stringify(fresh()))).toBe(409);

    const masked = {
      id: message,
      body: removed,
      source: { title: removed, excerpt: removed, locator: "p. 3" },
      additionalSources: [{ title: removed, excerpt: removed }],
    };

    expect(await read()).toMatchObject({
      question: { body: ask.body },
      replies: [masked],
      comments: [{ body: comment.body }],
    });
    const inspector = await asker.page.request.get(pilot.origin + "/pilot/workspace");
    expect(inspector.status()).toBe(200);
    expect(await inspector.text()).not.toContain("Restricted");
    expect(await search("Restricted")).toEqual([]);
    expect(await search(removed)).toMatchObject([{ id, excerpt: removed }]);
    expect((await sam.call("reply", reply)).threads[0]?.replies).toMatchObject([masked]);
    expect((await asker.call("comment", comment)).threads[0]?.replies).toMatchObject([masked]);

    const run = (action: string, target: string) =>
      promisify(execFile)(
        process.execPath,
        ["scripts/redact.ts", action, pilot.origin, "pilot", id, target, "copyright"],
        { env: { SIDEBAR_SECRET: secret } },
      );

    await run("restore", message);
    expect((await read())?.replies).toEqual(original.threads[0]?.replies);
    expect(await search(reply.body)).toMatchObject([{ id, excerpt: reply.body }]);
    expect(await sam.call("reply", reply)).toEqual(original);
    expect(await asker.call("comment", comment)).toEqual(followup);

    await run("redact", id);
    const commentId = followup.threads[0]?.comments?.[0]?.id ?? "";
    await run("redact", commentId);
    expect((await asker.call("ask", ask)).threads[0]?.question.body).toBe(removed);
    expect(await read()).toMatchObject({
      question: { body: removed },
      replies: [{ body: reply.body }],
      comments: [{ body: removed }],
    });
    await run("restore", id);
    expect(await read()).toMatchObject({
      question: { body: ask.body },
      comments: [{ body: removed }],
    });
    expect(await send(JSON.stringify(fresh()))).toBe(204);

    const deleted = await sam.page.request.post(pilot.origin + "/pilot/settings", {
      headers: { origin: pilot.origin },
      form: { deleteAccount: "yes" },
      maxRedirects: 0,
    });

    expect(deleted.status()).toBe(303);
    expect(await send(JSON.stringify({ ...fresh(), action: "restore" }))).toBe(409);
    expect((await read())?.replies[0]?.body).toBe(removed);
  } finally {
    await pilot.close();
  }
});
