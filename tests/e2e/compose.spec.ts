import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draft, responder } from "./companion.ts";
import { listen, workstation } from "./installation.ts";

// This synthetic provider runs inside the disposable container's private loopback network.
// Nothing is printed to Docker logs and the sign-in code exists only in tmpfs.
const mailbox = [
  'import {createServer} from "node:http"',
  'import {writeFileSync} from "node:fs"',
  "createServer(async (req,res) => {",
  '  if (req.headers.authorization !== "Bearer " + process.env.SIDEBAR_MAIL_TOKEN) return res.writeHead(403).end()',
  '  let body = ""',
  "  for await (const chunk of req) body += chunk",
  "  const code = JSON.parse(body).text.match(/is (\\d{6})\\b/)?.[1]",
  '  if (code) writeFileSync("/tmp/code", code, {mode:0o600})',
  "  res.writeHead(202).end()",
  '}).listen(9999,"127.0.0.1",() => writeFileSync("/tmp/ready","ok"))',
].join("\n");

test("upgrade and restore a Compose installation including grants, unresolved work and wake receipts", async ({
  browser,
}) => {
  const target = process.env.SIDEBAR_TEST_IMAGE;
  test.skip(!target || process.platform !== "linux", "Use a locally built image on Linux.");
  test.setTimeout(180000);
  const tmp = await realpath(await mkdtemp(join(tmpdir(), "sidebar-recovery-")));
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  await once(probe, "close");
  const origin = "http://127.0.0.1:" + port;
  const original = "sidebar-test-" + crypto.randomUUID();
  const restored = original + "-clean";
  let project = original;
  let image = process.env.SIDEBAR_PILOT_IMAGE ?? target;
  let manifest = process.env.SIDEBAR_PILOT_COMPOSE ?? "compose.yaml";

  const env = {
    HOME: tmp,
    PATH: process.env.PATH,
    DOCKER_HOST: "unix:///var/run/docker.sock",
    SIDEBAR_ORIGIN: origin,
    SIDEBAR_PORT: String(port),
    SIDEBAR_OWNER: "avery@example.invalid",
    SIDEBAR_HANDLE: "avery",
    SIDEBAR_FROM: "login@example.invalid",
    SIDEBAR_MAIL_URL: "http://127.0.0.1:9999/send",
    SIDEBAR_MAIL_TOKEN: crypto.randomUUID(),
    SIDEBAR_SECRET: crypto.randomUUID() + crypto.randomUUID(),
  };

  const compose = (args: string[], input?: Buffer) =>
    spawnSync(
      "docker",
      [
        "compose",
        "--env-file",
        "/dev/null",
        "-f",
        manifest,
        "-f",
        "compose.image.yaml",
        "-p",
        project,
        ...args,
      ],
      { env: { ...env, SIDEBAR_IMAGE: image }, input, timeout: 90000, maxBuffer: 67108864 },
    );

  function run(args: string[], input?: Buffer) {
    const child = compose(args, input);

    if (child.status !== 0)
      throw new Error("Compose " + args[0] + " failed in temporary installation");

    return child.stdout;
  }

  const start = async () => {
    run(["up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "75"]);
    await expect
      .poll(
        async () =>
          fetch(origin + "/pilot/workspace")
            .then((r) => r.status)
            .catch(() => 0),
        { timeout: 12000 },
      )
      .toBe(401);
  };

  const exec = ["exec", "-T", "sidebar"];

  const device = workstation(browser, tmp, origin, () =>
    run([...exec, "cat", "/tmp/code"]).toString(),
  );

  let calls = 0;

  const model = createServer(async (request, response) => {
    for await (const _chunk of request) {
      // Discard synthetic inputs.
    }

    calls++;
    response.end(
      JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: draft } }] }),
    );
  });

  try {
    await start();
    run(["exec", "-d", "-T", "sidebar", "node", "--input-type=module", "-e", mailbox]);
    await expect.poll(() => compose([...exec, "test", "-f", "/tmp/ready"]).status).toBe(0);
    const a = await device.pair("avery", "first");
    await a.invite("sam");
    const sam = await device.pair("sam", "desk");
    const other = await device.pair("sam", "other", sam.page);
    const request = { requestId: "before", to: "@sam", channel: "review", body: "Which revision?" };
    const originalItem = (await a.call("ask", request)).threads[0];

    if (!originalItem) throw new Error("Question not saved");

    const note = await a.call("feedback", {
      subject: "cli",
      kind: "missing_capability",
      actual: "Unknown preference",
      expected: "Allow sorting",
      workaround: "",
      requestId: "note",
    });

    await sam.manage({ client: "@sam/other", enabled: false });
    await a.page.goto("about:blank");
    await sam.page.goto("about:blank");
    run(["down"]);
    image = target;
    manifest = "compose.yaml";
    await start();
    expect((await fetch(origin + "/healthz")).status).toBe(204);
    const mark = await fetch(origin + "/mark.svg");
    expect(mark.headers.get("content-type")).toContain("image/svg+xml");
    const companion = await responder(device, sam, "@sam/desk", await listen(model));
    await companion.enable();
    await companion.approve();
    expect(await companion.once()).toMatchObject({ drafts: 1 });
    expect(calls).toBe(1);

    run(["stop", "sidebar"]);
    const offline = ["run", "--pull", "never", "-T", "--no-deps", "--rm", "sidebar"];
    const archive = run([...offline, "tar", "-C", "/data", "-czf", "-", "."]);
    project = restored;
    const restore = [...offline, "sh", "-ec", 'test -z "$(ls -A /data)" && tar -xzf - -C /data'];
    run(restore, archive);
    expect(compose(restore, archive).status).toBe(1);
    await start();

    expect((await a.call("ask", request)).threads[0]?.id).toBe(originalItem.id);
    expect((await a.call("triage")).reports?.[0]?.id).toBe(note.feedback?.id);
    expect((await other.post("/api/v1/operations", "{}")).status).toBe(403);
    expect(await companion.once()).toMatchObject({ drafts: 0 });
    expect(await companion.run("wake", "status")).toMatchObject({ state: "on", runs: 1, cents: 2 });
    expect(calls).toBe(1);
    const held = (await sam.call("read", { id: originalItem.id })).threads[0]?.claim?.draft;
    expect(held?.source).toEqual({ title: "Revision log", excerpt: "Revision C" });
    expect((await a.call("read", { id: originalItem.id })).threads[0]?.replies).toHaveLength(0);
  } finally {
    model.closeAllConnections();
    model.close();
    await device.close();

    for (const name of [restored, original]) {
      project = name;
      compose(["down", "--volumes"]);
    }

    await rm(tmp, { recursive: true, force: true });
  }
});
