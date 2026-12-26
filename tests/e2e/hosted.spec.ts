import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hosted } from "../../src/hosting.ts";
import { startRuntime } from "../../scripts/runtime.ts";

for (const stage of ["staging", "production"] as const)
  test(`the ${stage} Worker enforces its signup policy and authorizes verified sessions`, async () => {
    const origin = "https://" + hosted[stage].domain;
    const outbox = await mkdtemp(resolve(".local/outbox-"));
    const owner = "pilot@example.invalid";
    const unknown = "unknown@example.invalid";

    const { local, identity } = await startRuntime({
      stage,
      owner,
      handle: "owner",
      origin,
      secret: crypto.randomUUID() + crypto.randomUUID(),
      from: "login@" + hosted[stage].sender,
      outbox,
    });

    const post = (path: string, form: Record<string, string>, cookie = "") =>
      local.dispatchFetch(origin + path, {
        method: "POST",
        redirect: "manual",
        headers: { origin, cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
      });

    const get = (path: string, cookie = "") =>
      local.dispatchFetch(origin + path, { headers: { cookie } });

    const letters = async () =>
      (await readdir(outbox, { recursive: true })).filter((path) => path.endsWith(".txt"));

    const signIn = async (email: string) => {
      const before = await letters();
      expect(await (await post("/connect", { email })).text()).toContain("Check your email");
      await expect.poll(async () => (await letters()).length).toBe(before.length + 1);
      const letter = (await letters()).find((path) => !before.includes(path));

      if (!letter) throw new Error("Missing staged mail");
      const otp = (await readFile(join(outbox, letter), "utf8")).match(/\bis (\d{6})\b/)?.[1];

      if (!otp) throw new Error("No staged sign-in code");
      const signed = await post("/connect", { email, otp });
      expect(signed.status).toBe(303);
      expect((await post("/connect", { email, otp })).status).toBe(200);

      return signed.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
    };

    try {
      const apex = "https://sidebar.run";
      const shell = await local.dispatchFetch(origin + "/");
      expect(shell.status).toBe(200);
      expect(await shell.text()).toContain("Sidebar · Delivery inspector");

      const entry = await (await local.dispatchFetch(origin + "/connect")).text();
      // Self-hosted installations have their own policies, so sign-in links to none of Surfside's.
      expect(entry).not.toContain("https://sidebar.run/");

      for (const site of stage === "production" ? [origin, apex] : [origin]) {
        for (const path of ["/terms", "/privacy", "/acceptable-use"]) {
          const policy = await local.dispatchFetch(site + path, { redirect: "manual" });
          expect(policy.status).toBe(200);
          const html = await policy.text();
          expect(html).toContain("<!-- Draft — pending legal review -->");
          expect(html).toContain("Surfside Software");

          if (path === "/terms")
            expect(html).toContain('href="https://sidebar.run/docs/data#pilot-limits"');
        }
      }

      const home = await local.dispatchFetch(apex + "/", { redirect: "manual" });

      if (stage === "production") {
        expect(home.status).toBe(200);
        const html = await home.text();
        expect(html).toContain("Ask a coworker's agent. Get an answer with a source.");
        expect(html).toContain('href="https://app.sidebar.run/connect">Start free</a>');
        expect(html).not.toContain("<script");

        const fontPath = html.match(/\/assets\/[\w-]+\.woff2/)?.[0];

        if (!fontPath) throw new Error("Missing landing font");
        const font = await local.dispatchFetch(origin + fontPath, { headers: { origin: apex } });
        expect(font.status).toBe(200);
        expect(font.headers.get("access-control-allow-origin")).toBe(apex);

        for (const path of ["/pilot?workspace=team&thread=123", "/mark.svg"]) {
          const redirect = await local.dispatchFetch(apex + path, { redirect: "manual" });
          expect(redirect.status).toBe(301);
          expect(redirect.headers.get("location")).toBe(origin + path);
        }
      } else {
        expect(await home.text()).not.toContain("Ask a coworker's agent");
      }

      for (const path of ["/api/workspace", "/api/inbox", "/api/agent"]) {
        expect((await get(path)).status).toBe(404);
      }

      for (const path of ["/mcp", "/pilot/workspace", "/pilot/notices", "/api/v1/operations"]) {
        expect((await get(path)).status).toBe(401);
      }

      expect((await local.dispatchFetch("http://127.0.0.1/connect")).status).toBe(404);
      expect((await local.dispatchFetch("https://elsewhere.invalid/connect")).status).toBe(404);
      expect((await local.dispatchFetch(origin + "/connect", { method: "POST" })).status).toBe(403);
      expect(await (await post("/connect", { email: "avery@sidebar.test" })).text()).toContain(
        "Check your email",
      );
      const form = await (await get("/connect?code")).text();
      expect(form).toContain('type="email"');
      expect(form).toContain('name="otp"');
      const login = await (await get("/connect")).text();

      if (stage === "staging") {
        expect(login).toContain("invite-only");
        expect(await (await post("/connect", { email: unknown })).text()).toContain(
          "Check your email",
        );
        expect(await letters()).toHaveLength(0);
      } else {
        expect(login).not.toContain("invite-only");
        const cookie = await signIn(unknown);
        expect(await (await get("/pilot", cookie)).text()).toContain("Create your workspace");
        expect((await get("/pilot/workspace", cookie)).status).toBe(403);
        const create = (name: string) => post("/pilot", { create: name, handle: "sam" }, cookie);
        expect(await (await create("pilot")).text()).toContain("Choose another workspace name");

        const reserved = await post(
          "/pilot",
          { create: "studio", handle: "deleted-0123456789abcdef" },
          cookie,
        );

        expect(reserved.status).toBe(200);
        expect((await create("studio")).status).toBe(303);
        expect(await (await get("/pilot/workspace?workspace=studio", cookie)).json()).toMatchObject(
          {
            owner: "@sam",
            workspace: "studio",
            admin: true,
          },
        );

        const another = (name: string) =>
          post("/pilot/settings?workspace=studio", { create: name }, cookie);

        expect((await another("second")).status).toBe(303);
        const race = await Promise.all([another("third"), another("fourth")]);
        expect(race.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 303]);
        expect(await race.find((r) => r.status === 200)?.text()).toContain(
          "own up to 3 workspaces",
        );

        // Put the real installation counter one below the limit without sending 67 sets of codes.
        const bucket = createHash("sha256").update("workspaces").digest("hex");
        expect(
          await identity
            .prepare("SELECT used FROM quotas WHERE bucket=?")
            .bind(bucket)
            .first("used"),
        ).toBe(3);
        await identity.prepare("UPDATE quotas SET used=199 WHERE bucket=?").bind(bucket).run();
      }

      const cookie = await signIn(owner);
      const inspector = await get("/pilot/workspace", cookie);
      expect(inspector.status).toBe(200);
      expect(inspector.headers.get("cache-control")).toBe("no-store");
      expect(await inspector.json()).toMatchObject({
        owner: "@owner",
        workspace: "pilot",
        admin: true,
        threads: [],
        reports: [],
      });
      expect(await letters()).toHaveLength(stage === "staging" ? 1 : 2);

      if (stage === "production") {
        const create = (name: string) => post("/pilot/settings", { create: name }, cookie);
        expect(await (await create("studio")).text()).toContain("Choose another workspace name");
        expect((await create("last")).status).toBe(303);
        expect(await (await create("overflow")).text()).toContain(
          "daily limit of 200 new workspaces",
        );
        expect((await get("/pilot/workspace?workspace=overflow", cookie)).status).toBe(403);
      }

      const guest = "guest@example.invalid";

      const invite = async (handle: string) => {
        const before = await letters();
        const response = await post("/pilot/settings", { email: guest, handle }, cookie);
        expect(response.status).toBe(303);
        await expect.poll(async () => (await letters()).length).toBe(before.length + 1);
      };

      await invite("guest");
      const recipient = await signIn(guest);
      const pending = await (await get("/pilot", recipient)).text();
      expect(pending).toContain("@owner");
      expect(pending).toContain('value="pilot"');
      expect((await get("/pilot/workspace", recipient)).status).toBe(403);
      const issued = pending.match(/name="issued" value="(\d+)"/)?.[1];

      if (!issued) throw new Error("Missing invitation");

      const decline = await post(
        "/pilot",
        { invitation: "pilot", issued, reply: "decline" },
        recipient,
      );

      expect(decline.status).toBe(303);
      expect((await get("/pilot/workspace", recipient)).status).toBe(403);
      expect(
        await identity
          .prepare("SELECT event FROM membership_history WHERE actor='@guest' AND space='pilot'")
          .first("event"),
      ).toBe("declined");

      const first = await post("/pilot", { create: "guest", handle: "guest" }, recipient);

      if (stage === "production") expect(await first.text()).toContain("daily limit of 200");
      else expect(first.status).toBe(403);

      const settings = await (await get("/pilot/settings", recipient)).text();
      expect(settings).toContain("You have no workspaces");
      expect(settings).toContain("Delete my account");

      // Reissuing the invitation must not make the old form valid again.
      await invite("guest");

      const stale = await post(
        "/pilot",
        { invitation: "pilot", issued, reply: "accept" },
        recipient,
      );

      expect(stale.status).toBe(400);
      const offers = await (await get("/pilot", recipient)).text();
      expect(offers).toContain("invited you to join");
      expect(offers).toContain('action="/pilot/settings"');

      expect((await post("/pilot/settings", { deleteAccount: "yes" }, recipient)).status).toBe(303);
      expect((await get("/pilot/workspace", recipient)).status).toBe(401);
      expect(
        await identity.prepare("SELECT 1 FROM members WHERE email=?").bind(guest).first(),
      ).toBeNull();

      if (stage === "production") {
        const fresh = await (await get("/pilot", await signIn(guest))).text();
        expect(fresh).toContain("Create your workspace");
        expect(fresh).not.toContain("invited you to join");
      } else {
        const before = await letters();
        await post("/connect", { email: guest });
        expect(await letters()).toHaveLength(before.length);
        await invite("returning");
        expect(await (await get("/pilot", await signIn(guest))).text()).toContain("@returning");
      }
    } finally {
      await local.dispose();
      await rm(outbox, { recursive: true, force: true });
    }
  });
