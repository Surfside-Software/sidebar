import { expect, test as base } from "@playwright/test";
import { Response as LocalResponse } from "miniflare";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { startRuntime } from "../../scripts/runtime.ts";
import { appOrigin, hosted } from "../../src/hosting.ts";
import { invitationMail } from "../../src/account-pages.ts";

const owner = "owner@example.invalid";
const guest = "guest@example.invalid";
const ip = "192.0.2.1";

async function production(outbox: string) {
  const secret = crypto.randomUUID() + crypto.randomUUID();

  const { local, identity } = await startRuntime({
    stage: "production",
    origin: appOrigin,
    owner,
    handle: "avery",
    from: "login@" + hosted.production.sender,
    secret,
    outbox,
    turnstileSiteKey: "public-key",
    turnstileSecret: "private-key",
    outboundService: {
      type: "fetcher",
      async handler(request) {
        const body = new URLSearchParams(await request.text());

        if (
          request.url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify" ||
          request.method !== "POST" ||
          body.get("secret") !== "private-key"
        )
          return new LocalResponse(null, { status: 400 });
        const token = body.get("response");

        if (token === "offline") return new LocalResponse(null, { status: 503 });

        return LocalResponse.json({
          success: token !== "invalid",
          hostname: token === "elsewhere" ? "elsewhere.invalid" : hosted.production.domain,
        });
      },
    },
  });

  const get = (path: string, cookie = "") =>
    local.dispatchFetch(appOrigin + path, { headers: { cookie }, redirect: "manual" });

  const post = (path: string, form: Record<string, string>, cookie = "", address = ip) =>
    local.dispatchFetch(appOrigin + path, {
      method: "POST",
      redirect: "manual",
      headers: {
        origin: appOrigin,
        cookie,
        "cf-connecting-ip": address,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    });

  const requestCode = async (email: string, address = ip, token = "valid") =>
    (await post("/connect", { email, "cf-turnstile-response": token }, "", address)).text();

  const letters = async () =>
    (await readdir(outbox, { recursive: true })).filter((path) => path.endsWith(".txt"));

  const delivery = async (send: () => Promise<void>) => {
    const before = await letters();
    await send();
    await expect.poll(async () => (await letters()).length).toBe(before.length + 1);
    const letter = (await letters()).find((path) => !before.includes(path));

    if (!letter) throw new Error("Missing email");

    return readFile(join(outbox, letter), "utf8");
  };

  const getCode = async (email: string) => {
    const letter = await delivery(async () => {
      const html = await requestCode(email);
      expect(html).toContain("Check your email");
      expect(html).not.toContain("turnstile");
    });

    const otp = letter.match(/\bis (\d{6})\b/)?.[1];

    if (!otp) throw new Error("Missing sign-in code");

    return otp;
  };

  const signIn = async (email: string, existingCode?: string) => {
    const otp = existingCode ?? (await getCode(email));
    const signed = await post("/connect", { email, otp });
    expect(signed.status).toBe(303);

    return signed.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  };

  const operator = async (...args: string[]) => {
    const sql = execFileSync(process.execPath, ["scripts/block-account.ts", ...args], {
      env: { SIDEBAR_SECRET: secret },
      encoding: "utf8",
    });

    expect(sql).not.toContain("@");
    expect(sql).not.toContain(secret);
    await identity.exec(sql);
  };

  return { local, identity, get, post, requestCode, letters, delivery, getCode, signIn, operator };
}

const test = base.extend<{ site: Awaited<ReturnType<typeof production>> }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructuring even without fixture dependencies.
  site: async ({}, use) => {
    const outbox = await mkdtemp(resolve(".local/abuse-"));
    const site = await production(outbox);

    try {
      await use(site);
    } finally {
      await site.local.dispose();
      await rm(outbox, { recursive: true, force: true });
    }
  },
});

test("only a successful Siteverify response permits a code, and OTP entry needs no widget", async ({
  site,
}) => {
  const entry = await site.get("/connect");
  const html = await entry.text();
  expect(html).toContain('data-sitekey="public-key"');
  expect(html).not.toContain("private-key");
  expect(entry.headers.get("content-security-policy")).toContain(
    "frame-src https://challenges.cloudflare.com",
  );
  expect(await (await site.get("/connect?code")).text()).not.toContain("turnstile");
  expect(await (await site.post("/connect", { email: owner })).text()).toContain(
    "Complete the verification",
  );

  for (const token of ["offline", "invalid", "elsewhere"])
    expect(await site.requestCode(owner, ip, token)).toContain("Complete the verification");

  expect(await site.letters()).toHaveLength(0);
  expect(await site.identity.prepare("SELECT 1 FROM verification").first()).toBeNull();
  await site.signIn(owner);
});

test("a block silently stops sign-in until the operator lifts it", async ({ site }) => {
  await site.operator("block", guest.toUpperCase(), "spam");
  const blocked = await site.requestCode(guest);
  expect(blocked).toContain("Check your email");
  expect(await site.letters()).toHaveLength(0);
  expect(await site.identity.prepare("SELECT 1 FROM verification").first()).toBeNull();

  await site.operator("unblock", guest);
  const cookie = await site.signIn(guest);
  expect((await site.get("/pilot", cookie)).status).toBe(200);
  const otp = await site.getCode(guest);
  await site.operator("block", guest, "spam");
  expect((await site.post("/connect", { email: guest, otp })).status).toBe(200);
  expect((await site.post("/pilot", { create: "team", handle: "guest" }, cookie)).status).toBe(403);
});

test("a block stops a signed-in invitee from accepting an outstanding invitation", async ({
  site,
}) => {
  const cookie = await site.signIn(owner);
  await site.delivery(async () => {
    expect(
      (await site.post("/pilot/settings", { email: guest, handle: "guest" }, cookie)).status,
    ).toBe(303);
  });
  const recipient = await site.signIn(guest);
  const pending = await (await site.get("/pilot", recipient)).text();
  const issued = pending.match(/name="issued" value="(\d+)"/)?.[1];

  if (!issued) throw new Error("Missing invitation");
  await site.operator("block", guest, "spam");
  const form = { invitation: "pilot", issued, reply: "accept" };
  expect((await site.post("/pilot", form, recipient)).status).toBe(403);
  expect((await site.get("/pilot/workspace", cookie)).status).toBe(200);
});

test("one IP can request ten codes per hour and each address can receive five", async ({
  site,
}) => {
  for (let i = 0; i < 10; i++)
    expect(await site.requestCode(i < 5 ? owner : guest)).toContain("Check your email");

  const other = "192.0.2.2";
  const next = "next@example.invalid";
  expect(await site.requestCode(next)).toContain("limit was reached");
  expect(await site.requestCode(owner, other)).toContain("limit was reached");
  expect(await site.requestCode(next, other)).toContain("Check your email");
  await expect.poll(async () => (await site.letters()).length).toBe(11);
});

test("exhausting open signup leaves codes available for members and pending invitees", async ({
  site,
}) => {
  const bucket = createHash("sha256").update("mail:signup").digest("hex");
  await site.identity
    .prepare("INSERT INTO quotas VALUES (?, ?, 299)")
    .bind(bucket, Date.now() + 3600_000)
    .run();
  await site.delivery(async () => {
    expect(await site.requestCode("last@example.invalid")).toContain("Check your email");
  });
  expect(await site.requestCode("next@example.invalid")).toContain("limit was reached");
  const cookie = await site.signIn(owner);
  await site.delivery(async () => {
    expect(
      (await site.post("/pilot/settings", { email: guest, handle: "guest" }, cookie)).status,
    ).toBe(303);
  });
  await site.signIn(guest);
});

test("an invitation link suppresses invitations, never sign-in codes, until the recipient accepts", async ({
  site,
}) => {
  const cookie = await site.signIn(owner);

  const invite = async () => {
    expect(
      (await site.post("/pilot/settings", { email: guest, handle: "guest" }, cookie)).status,
    ).toBe(303);
  };

  const letter = await site.delivery(invite);
  expect(letter).toContain('Workspace: "pilot"');
  expect(letter).toContain('Inviter: "@avery"');
  expect(letter).toContain("Sidebar didn’t write");
  expect(letter).toContain("ignore this email");
  const link = letter.match(/https:\/\/app\.sidebar\.run(\/unsubscribe\?token=[\w.-]+)/)?.[1];

  if (!link) throw new Error("Missing unsubscribe link");
  const tampered = link.slice(0, -1) + (link.endsWith("A") ? "B" : "A");
  expect((await site.post(tampered, {})).status).toBe(400);
  expect(await (await site.get(link)).text()).toContain("Unsubscribe");
  expect((await site.post(link, {})).status).toBe(200);
  const before = (await site.letters()).length;
  await invite();
  expect(await site.letters()).toHaveLength(before);
  // Unsubscribing stops invitations, never the person's own sign-in codes.
  const recipient = await site.signIn(guest);
  const pending = await (await site.get("/pilot", recipient)).text();
  const issued = pending.match(/name="issued" value="(\d+)"/)?.[1];

  if (!issued) throw new Error("Missing invitation");
  expect(await site.letters()).toHaveLength(before + 1);
  expect(
    (await site.post("/pilot", { invitation: "pilot", issued, reply: "accept" }, recipient)).status,
  ).toBe(303);
  const listed = await site.identity.prepare("SELECT COUNT(*) AS n FROM never_email").first("n");
  expect(listed).toBe(0);
});

test("the daily inviter allowance follows the same owner across workspaces", async ({ site }) => {
  const cookie = await site.signIn(owner);
  expect((await site.post("/pilot/settings", { create: "second" }, cookie)).status).toBe(303);

  const bucket = createHash("sha256")
    .update("inviter:" + owner)
    .digest("hex");

  await site.identity
    .prepare("INSERT INTO quotas VALUES (?, ?, 19)")
    .bind(bucket, Date.now() + 3600_000)
    .run();
  const form = { email: guest, handle: "guest" };
  expect((await site.post("/pilot/settings?workspace=pilot", form, cookie)).status).toBe(303);
  const denied = await site.post("/pilot/settings?workspace=second", form, cookie);
  expect(await denied.text()).toContain("Daily invitation limit reached");
});

test("the invitation formatter escapes quoted values even outside the workspace name grammar", () => {
  const letter = invitationMail(
    'studio "name"\r\n<next>&',
    "@avery",
    appOrigin,
    appOrigin + "/unsubscribe",
  );

  expect(letter.subject).toBe("Invitation to Sidebar");
  expect(letter.text).toContain('Workspace: "studio &quot;name&quot; &lt;next&gt;&amp;"');
  expect(letter.text).toContain('Inviter: "@avery"');
});
