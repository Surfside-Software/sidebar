import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { Response as LocalResponse } from "miniflare";
import { createHash, randomBytes } from "node:crypto";
import { recipientKey } from "../../src/mail-preferences.ts";
import { startRuntime } from "../../scripts/runtime.ts";

const registration = "/api/auth/oauth2/register";
const client = Schema.decodeUnknownSync(Schema.Struct({ client_id: Schema.String }));

test("HTTPS callbacks are disabled by default", async ({ request }) => {
  const response = await request.post(registration, {
    data: {
      redirect_uris: ["https://app.example.org/callback"],
      token_endpoint_auth_method: "none",
    },
  });

  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({ error: "invalid_redirect_uri" });
});

test("only registered destinations receive consent and abandoned registrations expire", async ({
  page,
  request,
}) => {
  const letters = new Map<string, string>();
  const secret = crypto.randomUUID() + crypto.randomUUID();
  const verifier = randomBytes(32).toString("base64url");

  const { local, identity } = await startRuntime({
    stage: "development",
    origin: "http://127.0.0.1",
    owner: "avery@sidebar.test",
    handle: "avery",
    keys: "{}",
    secret,
    oauthRedirectHosts: "other.example.org, APP.example.org",
    mailbox: {
      type: "fetcher",
      async handler(request) {
        letters.set(new URL(request.url).pathname, await request.text());

        return new LocalResponse(null, { status: 204 });
      },
    },
  });

  try {
    const { origin } = await local.ready;
    const callback = "https://app.example.org/callback";

    const register = (redirects: string[], type = "web") =>
      request.post(origin + registration, {
        data: {
          client_name: "Example <app>",
          redirect_uris: redirects,
          token_endpoint_auth_method: "none",
          application_type: type,
          grant_types: ["authorization_code", "refresh_token"],
        },
      });

    const authorize = (id: string, uri: string) =>
      origin +
      "/api/auth/oauth2/authorize?" +
      new URLSearchParams({
        client_id: id,
        redirect_uri: uri,
        response_type: "code",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        scope: "sidebar offline_access",
        resource: origin + "/mcp",
        state: crypto.randomUUID(),
      });

    const mixed = await register([callback, "https://sub.app.example.org/callback"]);
    expect(mixed.status()).toBe(400);
    expect(await mixed.json()).toMatchObject({ error: "invalid_redirect_uri" });
    const hosted = await register([callback]);
    expect(hosted.status()).toBe(201);
    const { client_id } = client(await hosted.json());

    const loopback = await register(
      ["http://localhost:3123/start", "http://[::1]:3456/start", "http://127.0.0.1:4567/start"],
      "native",
    );

    expect(loopback.status()).toBe(201);
    const native = client(await loopback.json());

    for (const url of [
      authorize(client_id, callback + "/extra"),
      authorize(native.client_id, "http://localhost:3123/other"),
      authorize(native.client_id, "http://127.0.0.2:3123/start"),
    ]) {
      await page.goto(url);
      const destination = new URL(page.url());
      expect(destination.origin).toBe(origin);
      expect(destination.pathname).toBe("/api/auth/error");
      expect(destination.searchParams.get("error")).toBe("invalid_redirect");
    }

    // A native client may pick a new loopback port on each sign-in.
    await page.goto(authorize(native.client_id, "http://localhost:3999/start"));
    expect(new URL(page.url()).pathname).not.toBe("/api/auth/error");

    await page.goto(authorize(client_id, callback));
    await page.getByLabel("Email").fill("avery@sidebar.test");
    await page.getByRole("button", { name: "Get code" }).click();
    await page.getByLabel("One-time code").fill(letters.get("/avery") ?? "");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("app.example.org", { exact: true })).toBeVisible();
    expect(letters.has("/avery.connection")).toBe(false);

    const granted = await page.request.post(page.url(), {
      headers: { origin },
      form: { decision: "allow", workspace: "pilot", alias: "desk" },
      maxRedirects: 0,
    });

    expect(granted.status()).toBe(303);
    const mail = letters.get("/avery.connection");
    expect(mail).toMatch(/@avery\/desk connected to workspace pilot at \d{4}-\d{2}-\d{2}T/);
    expect(mail).toContain("Example &lt;app&gt;");
    expect(mail).toContain(origin + "/pilot?workspace=pilot");

    await identity
      .prepare("UPDATE oauthClient SET createdAt=?")
      .bind(new Date(Date.now() - 25 * 3600_000).toISOString())
      .run();
    const fresh = await register([callback]);
    expect(fresh.status()).toBe(201);
    const rows = await identity.prepare("SELECT clientId FROM oauthClient").all();
    expect(rows.results).toEqual(
      expect.arrayContaining([
        { clientId: client_id },
        { clientId: client(await fresh.json()).client_id },
      ]),
    );
    expect(rows.results).toHaveLength(2);

    await test.step("blocking an account denies its browser and agent on their next request", async () => {
      const code = new URL(granted.headers().location ?? "").searchParams.get("code");

      if (!code) throw new Error("Missing authorization code");

      const token = await request.post(origin + "/api/auth/oauth2/token", {
        form: {
          grant_type: "authorization_code",
          client_id,
          redirect_uri: callback,
          code_verifier: verifier,
          code,
          resource: origin + "/mcp",
        },
      });

      expect(token.status()).toBe(200);

      const { access_token } = Schema.decodeUnknownSync(
        Schema.Struct({ access_token: Schema.String }),
      )(await token.json());

      const agent = () =>
        request.get(origin + "/api/v1/view", {
          headers: { authorization: "Bearer " + access_token },
        });

      const browser = () => page.request.get(origin + "/pilot/workspace");
      expect((await browser()).status()).toBe(200);
      expect((await agent()).status()).toBe(200);
      await identity
        .prepare("INSERT INTO blocked_accounts VALUES (?, 'spam', ?)")
        .bind(recipientKey(secret, "avery@sidebar.test"), Date.now())
        .run();
      expect((await browser()).status()).toBe(403);
      expect((await agent()).status()).toBe(403);
    });
  } finally {
    await local.dispose();
  }
});
