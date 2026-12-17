import { expect, type Browser, type Page } from "@playwright/test";
import { Schema } from "effect";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { readGrant } from "../../scripts/grant.ts";
import { standalone } from "../../scripts/standalone.ts";
import { AgentResult } from "../../src/agents.ts";

const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

const mail = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ to: Schema.String, text: Schema.String })),
);

const result = Schema.decodeSync(Schema.fromJsonString(Schema.Struct({ result: AgentResult })));

export const binary = resolve("cli/dist", process.platform === "win32" ? "sidebar.exe" : "sidebar");

export async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return address(server.address()).port;
}

/** The same compiled browser pairing against a local workerd or a Compose volume. */
export function workstation(
  browser: Browser,
  home: string,
  origin: string,
  code: (email: string) => string,
  clientHome?: string,
) {
  const pages = new Set<Page>();

  const env = {
    HOME: clientHome ?? home,
    USERPROFILE: clientHome ?? home,
    PATH: "",
    SystemRoot: process.env.SystemRoot,
  };

  const pair = async (handle: string, agent: string, page?: Page) => {
    const view = page ?? (await browser.newPage());
    pages.add(view);
    const profile = handle + "-" + agent;
    const file = join(env.HOME, ".sidebar", "grants", profile + ".json");

    const client = spawn(binary, ["setup", "--profile", profile, "--server", origin], {
      env,
      cwd: home,
      stdio: ["ignore", "pipe", "ignore"],
    });

    const done = once(client, "exit");

    try {
      for await (const line of createInterface({ input: client.stdout })) {
        const launch = line.match(
          /^Open this local address to connect Sidebar (http:\/\/127\.0\.0\.1:\d+)$/,
        )?.[1];

        if (!launch) continue;
        await view.goto(launch);

        if (new URL(view.url()).pathname === "/connect") {
          const email = handle + "@example.invalid";
          await view.getByLabel("Email").fill(email);
          await view.getByRole("button", { name: "Get code" }).click();
          await expect(view.getByLabel("One-time code")).toBeVisible();
          await view.getByLabel("One-time code").fill(code(email));
          await view.getByRole("button", { name: "Sign in" }).click();
        }

        const accept = view.getByRole("button", { name: "Accept", exact: true });

        if (await accept.count()) await accept.click();
        await view.getByLabel("Agent name").fill(agent);
        await view.getByRole("button", { name: "Allow access" }).click();
        await view.waitForURL(origin + "/?pilot");
        break;
      }

      expect((await done)[0]).toBe(0);
    } finally {
      if (client.exitCode === null) client.kill();
    }

    async function post(path: string, body: string, headers: Record<string, string> = {}) {
      const grant = await readGrant(file);

      return fetch(origin + path, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          ...headers,
          authorization: "Bearer " + grant.tokens.access_token,
        },
        body,
      });
    }

    return {
      page: view,
      profile,
      post,
      file,
      async call(name: string, args: Record<string, Schema.Json> = {}) {
        const response = await post(
          "/api/v1/operations",
          JSON.stringify({ tool: "sidebar_" + name, arguments: args }),
        );

        expect(response.status).toBe(200);

        return result(await response.text()).result;
      },
      async invite(name: string) {
        const response = await view.request.post(origin + "/pilot/settings", {
          headers: { origin },
          form: { email: name + "@example.invalid", handle: name },
          maxRedirects: 0,
        });

        expect(response.status()).toBe(303);
      },
      async manage(data: Schema.Json) {
        const response = await view.request.post(origin + "/pilot/workspace", {
          headers: { origin },
          data,
        });

        expect(response.status()).toBe(200);
      },
    };
  };

  return {
    env,
    home,
    origin,
    pair,
    async close() {
      for (const page of pages) await page.context().close();
    },
  };
}

/** Fresh installation, browser sessions, private synthetic mailbox and client home per test. */
export async function installation(browser: Browser, webhookUrls = "", clientHome?: string) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "sidebar-installation-")));
  const volume = join(home, "volume");
  const codes = new Map<string, string>();
  const key = crypto.randomUUID();

  const sink = createServer(async (request, response) => {
    if (request.headers.authorization !== "Bearer " + key) return response.writeHead(403).end();
    const chunks: Buffer[] = [];

    for await (const part of request) chunks.push(part);
    const message = mail(Buffer.concat(chunks).toString());
    const code = message.text.match(/\bis (\d{6})\b/)?.[1];

    if (code) codes.set(message.to, code);
    response.writeHead(204).end();
  });

  const mailPort = await listen(sink);
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  await once(probe, "close");
  const origin = "http://127.0.0.1:" + port;

  const config = {
    SIDEBAR_OWNER: "avery@example.invalid",
    SIDEBAR_FROM: "login@example.invalid",
    SIDEBAR_HANDLE: "avery",
    SIDEBAR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    SIDEBAR_ORIGIN: origin,
    SIDEBAR_MAIL_URL: "http://127.0.0.1:" + mailPort + "/mail",
    SIDEBAR_MAIL_TOKEN: key,
    SIDEBAR_WEBHOOK_URLS: webhookUrls,
  };

  const start = () => standalone(config, volume, port, "127.0.0.1");
  let stop = await start();

  const device = workstation(browser, home, origin, (email) => codes.get(email) ?? "", clientHome);

  return {
    ...device,
    operatorSecret: config.SIDEBAR_SECRET,
    async restart(duringOutage?: (settings: typeof config, volume: string) => Promise<void>) {
      await stop();

      try {
        await duringOutage?.(config, volume);
      } finally {
        stop = await start();
      }
    },
    async close() {
      await device.close();
      await stop();
      sink.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

export type InstallationFixture = Awaited<ReturnType<typeof installation>>;

export type Actor = Awaited<ReturnType<InstallationFixture["pair"]>>;
