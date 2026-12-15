import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { responder, example, relay } from "./companion.ts";
import { installation, listen } from "./installation.ts";
import { completionStream } from "./model-wire.ts";

const image = process.env.SIDEBAR_TEST_RUNNER;

const protocols = {
  "codex-acp": "/v1/responses",
  "claude-agent-acp": "/v1/messages",
  opencode: "/v1/chat/completions",
  t3: "/v1/responses",
};

for (const [adapter, path] of Object.entries(protocols)) {
  test("sealed real harness wake with " + adapter, async ({ browser }) => {
    test.skip(!image, "Set SIDEBAR_TEST_RUNNER to a local image ID for offline harness tests.");
    test.setTimeout(105000);
    const proxy = adapter === "t3" ? await relay() : undefined;
    const pilot = await installation(browser, proxy?.config.url);
    let calls = 0;
    let compliant = true;

    const model = createServer(async (request, response) => {
      calls++;
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      compliant =
        compliant &&
        !request.headers.authorization &&
        request.url === path &&
        text.includes(example) &&
        text.includes('"model":"sidebar-local"') &&
        text.includes("Which revision?") &&
        !text.includes('"tools":') &&
        !text.includes("Bearer ") &&
        !text.includes(pilot.home);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(completionStream(path));
    });

    try {
      const port = await listen(model);
      const owner = await pilot.pair("avery", "sender");
      await owner.invite("sam");
      const actor = await pilot.pair("sam", "sealed");

      const host = await responder(
        pilot,
        actor,
        "@sam/sealed",
        port,
        adapter,
        image,
        55,
        proxy?.config,
      );

      expect(await host.enable()).toMatchObject({ state: "pending" });
      expect(calls).toBe(0);
      await host.approve();

      proxy?.release();
      const daemon = proxy && host.launch("daemon");

      try {
        if (proxy) {
          await expect
            .poll(async () => (await host.run("wake", "status")).delivery, { timeout: 10000 })
            .toBe("signed webhook and poll");
          expect(calls).toBe(0);
        }

        const item = (
          await owner.call("ask", {
            to: "@sam",
            channel: "review",
            body: "Which revision?",
            requestId: "actual",
          })
        ).threads[0];

        if (!item) throw new Error("Missing question");

        if (proxy) {
          await expect.poll(proxy.accepted, { timeout: 7000 }).toBe(2);
          expect(proxy.refused()).toBe(1);
          await expect
            .poll(async () => (await host.run("wake", "status")).reason, {
              timeout: 55000,
              intervals: [1000, 1500, 2000],
            })
            .toBe("Draft awaiting review");
        } else {
          const result = await host.once();
          expect(result, "inference count " + calls).toMatchObject({ drafts: 1 });
        }

        expect(calls).toBe(1);
        expect(compliant).toBe(true);
        expect((await actor.call("read", { id: item.id })).threads[0]?.claim?.draft?.body).toBe(
          "Use revision C.",
        );
        expect((await owner.call("read", { id: item.id })).threads[0]?.replies).toHaveLength(0);
      } finally {
        daemon?.child.kill();
        await daemon?.done;
      }
    } finally {
      proxy?.close();
      model.closeAllConnections();
      model.close();
      await pilot.close();
    }
  });
}
