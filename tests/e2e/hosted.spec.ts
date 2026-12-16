import { expect, test } from "@playwright/test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hosted } from "../../src/hosting.ts";
import { startRuntime } from "../../scripts/runtime.ts";

for (const stage of ["staging", "production"] as const)
  test(`the ${stage} Worker uses the simulated email binding only for members and authorizes its browser session`, async () => {
    const origin = "https://" + hosted[stage].domain;
    const outbox = await mkdtemp(resolve(".local/outbox-"));
    const owner = "pilot@example.invalid";

    const { local } = await startRuntime({
      stage,
      owner,
      handle: "owner",
      origin,
      secret: crypto.randomUUID() + crypto.randomUUID(),
      from: "login@" + hosted[stage].sender,
      outbox,
    });

    const connect = (email: string, otp?: string) => {
      const body = new URLSearchParams({ email });

      if (otp) body.set("otp", otp);

      return local.dispatchFetch(origin + "/connect", {
        method: "POST",
        redirect: "manual",
        headers: { origin, "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    };

    try {
      for (const path of ["/api/workspace", "/api/inbox", "/api/agent"]) {
        expect((await local.dispatchFetch(origin + path)).status).toBe(404);
      }

      for (const path of ["/mcp", "/pilot/workspace", "/pilot/notices", "/api/v1/operations"]) {
        expect((await local.dispatchFetch(origin + path)).status).toBe(401);
      }

      expect((await local.dispatchFetch("http://127.0.0.1/connect")).status).toBe(404);
      expect((await local.dispatchFetch("https://elsewhere.invalid/connect")).status).toBe(404);
      expect((await local.dispatchFetch(origin + "/connect", { method: "POST" })).status).toBe(403);
      expect(await (await connect("unknown@example.invalid")).text()).toContain("Check your email");
      expect(await (await connect("avery@sidebar.test")).text()).toContain("Check your email");
      expect(await (await connect(owner)).text()).toContain("Check your email");

      const letters = async () =>
        (await readdir(outbox, { recursive: true })).filter((path) => path.endsWith(".txt"));

      await expect.poll(async () => (await letters()).length).toBe(1);
      const [letter] = await letters();

      if (!letter) throw new Error("Missing staged mail");
      const code = (await readFile(join(outbox, letter), "utf8")).match(/\bis (\d{6})\b/)?.[1];

      if (!code) throw new Error("No staged sign-in code");
      const resume = await local.dispatchFetch(origin + "/connect?code");
      const form = await resume.text();
      expect(form).toContain('type="email"');
      expect(form).toContain('name="otp"');
      const signed = await connect(owner, code);
      expect(signed.status).toBe(303);

      const cookie = signed.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");

      const inspector = await local.dispatchFetch(origin + "/pilot/workspace", {
        headers: { cookie },
      });

      expect(inspector.status).toBe(200);
      expect(inspector.headers.get("cache-control")).toBe("no-store");
      expect(await inspector.json()).toMatchObject({
        owner: "@owner",
        workspace: "pilot",
        admin: true,
        threads: [],
        reports: [],
      });
      expect((await connect(owner, code)).status).toBe(200);
      expect((await letters()).length).toBe(1);
    } finally {
      await local.dispose();
      await rm(outbox, { recursive: true, force: true });
    }
  });
