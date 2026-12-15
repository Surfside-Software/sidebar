import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { standalone } from "../../scripts/standalone.ts";
import { AgentResult } from "../../src/agents.ts";

const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

const letter = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
      text: Schema.String,
    }),
  ),
);

test("an independent installation restores membership, a paired client, evidence and unresolved work", async ({
  page,
}) => {
  test.setTimeout(60000);
  const temp = await mkdtemp(resolve(".local/recovery-"));
  const volume = join(temp, "original");
  const backup = join(temp, "archive");
  const restored = join(temp, "restored");
  const bin = resolve("cli/dist", process.platform === "win32" ? "sidebar.exe" : "sidebar");
  const env = { ...process.env, HOME: temp, USERPROFILE: temp };
  const key = crypto.randomUUID();
  const owner = "pilot@example.invalid";
  const from = "login@example.invalid";
  const code = Promise.withResolvers<string>();

  const sink = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const part of request) chunks.push(part);
    const message = letter(Buffer.concat(chunks).toString());
    const otp = message.text.match(/\bis (\d{6})\b/)?.[1];

    if (
      request.headers.authorization === "Bearer " + key &&
      message.to === owner &&
      message.from === from &&
      otp
    ) {
      code.resolve(otp);
      response.writeHead(202).end();
    } else response.writeHead(400).end();
  });

  sink.listen(0, "127.0.0.1");
  await once(sink, "listening");
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = address(probe.address()).port;
  probe.close();
  await once(probe, "close");
  const origin = "http://127.0.0.1:" + port;

  const config = {
    SIDEBAR_OWNER: owner,
    SIDEBAR_FROM: from,
    SIDEBAR_HANDLE: "operator",
    SIDEBAR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
    SIDEBAR_ORIGIN: origin,
    SIDEBAR_MAIL_URL: "http://127.0.0.1:" + address(sink.address()).port + "/mail",
    SIDEBAR_MAIL_TOKEN: key,
  };

  await mkdir(volume, { mode: 0o700 });

  const archive = (...args: string[]) =>
    spawnSync(bin, args, { cwd: temp, env, timeout: 10000 }).status;

  let stop = await standalone(config, volume, port, "127.0.0.1");
  const client = new Client({ name: "portable-test", version: "1" });

  try {
    expect((await page.request.get(origin + "/healthz")).status()).toBe(204);
    expect((await page.request.get(origin + "/api/workspace")).status()).toBe(404);
    expect((await page.request.get(origin + "/pilot/workspace")).status()).toBe(401);

    const pair = spawn(bin, ["setup", "--profile", "review", "--server", origin], {
      cwd: temp,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });

    const done = once(pair, "exit");

    try {
      for await (const line of createInterface({ input: pair.stdout })) {
        const start = line.match(
          /^Open this local address to connect Sidebar (http:\/\/127\.0\.0\.1:\d+)$/,
        )?.[1];

        if (!start) continue;
        await page.goto(start);
        await page.getByLabel("Email").fill(owner);
        await page.getByRole("button", { name: "Get code" }).click();
        await expect(page.getByLabel("One-time code")).toBeVisible();
        await page.getByLabel("One-time code").fill(await code.promise);
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.getByLabel("Agent name").fill("desk");
        await page.getByRole("button", { name: "Allow access" }).click();
        await page.waitForURL(origin + "/?pilot");
        break;
      }

      expect((await done)[0]).toBe(0);
    } finally {
      if (pair.exitCode === null) pair.kill();
    }

    await client.connect(
      new StdioClientTransport({
        command: bin,
        args: ["mcp", "--profile", "review"],
        cwd: temp,
        env: { HOME: temp, USERPROFILE: temp },
        stderr: "ignore",
      }),
    );

    const call = async (name: string, args: Record<string, Schema.Json>) => {
      const value = await client.callTool({ name: "sidebar_" + name, arguments: args });
      expect(value.isError).not.toBe(true);

      return Schema.decodeUnknownSync(AgentResult)(value.structuredContent);
    };

    const send = {
      channel: "review",
      body: "Which package was approved?",
      requestId: "pack",
      source: { title: "Test index", excerpt: "See sheet 4.", locator: "page 9" },
    };

    const result = await call("ask", send);

    const issue = await call("feedback", {
      subject: "cli",
      kind: "missing_capability",
      actual: "No saved filter",
      expected: "Save the channel",
      workaround: "",
      requestId: "filter",
    });

    expect(issue.feedback?.status).toBe("sent");

    const check = async () => {
      const inbox = await call("inbox", { status: "waiting" });
      expect(inbox.client).toBe("@operator/desk");
      expect(inbox.threads).toEqual(result.threads);
      expect((await call("ask", send)).threads).toEqual(result.threads);
      expect((await call("triage", {})).reports).toMatchObject([
        { id: issue.feedback?.id, occurrences: 1 },
      ]);
      await page.goto(origin + "/pilot");
      await expect(page.getByText("Which package was approved?").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Feedback · 1" })).toBeVisible();
    };

    await check();
    await page.goto("about:blank");
    expect(archive("backup", "--data", volume, "--to", backup)).toBe(1);
    await stop();
    const other = join(temp, "private-file");
    const hardlink = join(volume, "linked");
    await writeFile(other, "synthetic");
    await link(other, hardlink);
    expect(archive("backup", "--data", volume, "--to", backup)).toBe(1);
    await rm(hardlink);
    expect(archive("backup", "--data", volume, "--to", backup)).toBe(0);
    expect(archive("restore", "--data", volume, "--from", backup)).toBe(1);
    stop = await standalone(config, volume, port, "127.0.0.1");
    await check();
    await page.goto("about:blank");
    await stop();
    expect(archive("restore", "--data", restored, "--from", backup)).toBe(0);
    await writeFile(join(backup, "damage"), "unexpected", { flag: "wx" });
    expect(archive("restore", "--data", join(temp, "damaged"), "--from", backup)).toBe(1);
    await expect(
      standalone({ ...config, SIDEBAR_SECRET: crypto.randomUUID() }, restored, port, "127.0.0.1"),
    ).rejects.toThrow("Configuration mismatch");
    stop = await standalone(config, restored, port, "127.0.0.1");
    await check();

    if (process.platform !== "win32") {
      await page.goto("about:blank");
      await stop();
      const settings = join(temp, "server.env");
      await writeFile(
        settings,
        Object.entries(config)
          .map(([key, value]) => key + "=" + value)
          .join("\n"),
        { mode: 0o600 },
      );

      expect(
        archive("serve", "--config", settings, "--data", temp, "--runtime", resolve(".")),
      ).toBe(1);

      const runtime = spawn(
        bin,
        [
          "serve",
          "--config",
          settings,
          "--runtime",
          resolve("."),
          "--port",
          String(port),
          "--data",
          restored,
        ],
        { env, cwd: temp, stdio: "ignore" },
      );

      const exit = once(runtime, "exit");
      stop = async () => {
        if (runtime.exitCode === null) runtime.kill("SIGTERM");
        await exit;
      };

      await expect
        .poll(async () =>
          fetch(origin + "/healthz")
            .then((result) => result.status)
            .catch(() => 0),
        )
        .toBe(204);
      await check();
    }
  } finally {
    await client.close();
    await stop();
    sink.close();
    await rm(temp, { recursive: true, force: true });
  }
});
