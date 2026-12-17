import { expect, test } from "@playwright/test";
import { Miniflare, Response as LocalResponse } from "miniflare";
import { runtimeOptions, startRuntime } from "../../scripts/runtime.ts";
import { Operation } from "../../src/agents.ts";
import { Directory } from "../../src/directory.ts";

const day = 86_400_000;

const settings = {
  stage: "development",
  owner: "avery@sidebar.test",
  handle: "avery",
  origin: "http://127.0.0.1:4173",
  secret: crypto.randomUUID(),
  keys: JSON.stringify({ Codex: "test", "Claude Code": "", "T3 Code": "" }),
  mailbox: { type: "fetcher", handler: () => new LocalResponse(null, { status: 403 }) },
} as const;

// Only this test's Miniflare manifest can bring an existing alarm forward.
const harness = `
import { Workspace as Base } from "./index.js";
export { default } from "./index.js";
export class Workspace extends Base {
  constructor(ctx, env) {
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS receipts (client TEXT, requestId TEXT, operation TEXT, response TEXT, PRIMARY KEY (client,requestId))");
    ctx.storage.sql.exec("INSERT OR IGNORE INTO receipts(client,requestId) VALUES ('Codex','legacy')");
    super(ctx, env);
  }
  async fetch(request) {
    if (new URL(request.url).pathname !== "/alarm") return super.fetch(request);
    const next = await this.ctx.storage.getAlarm();
    if (next && request.method === "POST") await this.ctx.storage.setAlarm(Date.now());
    return Response.json(next);
  }
}
`;

test("an idle workspace purges old receipts and audit rows, then schedules tomorrow's alarm", async () => {
  const options = await runtimeOptions(settings);
  const manifest = options.workers[0]?.config.manifest;

  if (!manifest) throw new Error("Missing Worker");
  manifest.modules["retention.js"] = { type: "esm", contents: harness };
  manifest.mainModule = "retention.js";
  const local = new Miniflare({ ...options, unsafeInspectDurableObjects: true });

  try {
    const before = Date.now();
    const spaces = await local.getDurableObjectNamespace("WORKSPACES", "sidebar");
    const workspace = spaces.getByName("demo");
    const db = await local.unsafeGetDurableObjectStorage("sidebar", "Workspace", { name: "demo" });

    const post = (requestId: string) =>
      workspace.fetch("https://workspace.invalid/api/agent", {
        method: "POST",
        headers: { authorization: "Bearer test", "content-type": "application/json" },
        body: JSON.stringify(
          Operation.cases.Post.make({ requestId, channel: "review", body: "A question" }),
        ),
      });

    const alarm = async (method: string) =>
      (await workspace.fetch("https://workspace.invalid/alarm", { method })).json();

    const old = await post("old");
    expect(old.status).toBe(200);
    const original = await old.text();
    const recent = await (await post("recent")).text();
    await db.exec("UPDATE receipts SET created=? WHERE requestId='old'", before - 91 * day);
    await db.exec("UPDATE receipts SET created=? WHERE requestId='recent'", before - 89 * day);
    await db.exec(
      "INSERT INTO audit VALUES ('@avery','granted','old',?),('@avery','revoked','recent',?)",
      before - 367 * day,
      before - 364 * day,
    );
    const threads = await db.exec("SELECT id,content FROM threads ORDER BY id");
    const scheduled = await alarm("POST");
    expect(scheduled).toBeGreaterThanOrEqual(before + day);
    expect(scheduled).toBeLessThanOrEqual(Date.now() + day);

    await expect
      .poll(() => db.exec("SELECT requestId FROM receipts ORDER BY requestId"))
      .toEqual([{ requestId: "legacy" }, { requestId: "recent" }]);
    expect(await db.exec("SELECT target FROM audit")).toEqual([{ target: "recent" }]);
    expect(await db.exec("SELECT id,content FROM threads ORDER BY id")).toEqual(threads);
    expect(await alarm("GET")).toBeGreaterThanOrEqual(before + day);
    expect(await (await post("recent")).text()).toBe(recent);
    const retry = await post("old");
    expect(retry.status).toBe(200);
    expect(await retry.text()).not.toBe(original);
    expect(await db.exec("SELECT id FROM threads")).toHaveLength(threads.length + 1);
  } finally {
    await local.dispose();
  }
});

test("directory cleanup runs once per day and keeps permanent workspace and handle records", async () => {
  const { local, identity } = await startRuntime(settings);

  try {
    const directory = new Directory(identity);
    const now = Date.now();

    const history = async () =>
      (await identity.prepare("SELECT event FROM membership_history ORDER BY rowid").all()).results;

    await identity
      .prepare(`INSERT INTO membership_history VALUES
      ('studio','@avery','workspace deleted','first',?1),
      ('studio','@sam','handle retired','studio:first',?1),
      ('studio','@avery','invited','@sam',?1),
      ('studio','@avery','accepted','@avery',?2)`)
      .bind(now - 367 * day, now - 364 * day)
      .run();

    const quotas = async () =>
      (await identity.prepare("SELECT bucket FROM quotas ORDER BY bucket").all()).results;

    await identity
      .prepare("INSERT INTO quotas VALUES ('expired',?,1),('live',?,2)")
      .bind(now - 1, now + day)
      .run();
    await directory.roster("studio");
    expect(await quotas()).toEqual([{ bucket: "live" }, { bucket: "membership-history" }]);

    const retained = [
      { event: "workspace deleted" },
      { event: "handle retired" },
      { event: "accepted" },
    ];

    expect(await history()).toEqual(retained);
    await identity.exec(
      "INSERT INTO membership_history VALUES ('','former','account deleted','',0)",
    );
    await directory.roster("another");
    expect(await history()).toEqual([...retained, { event: "account deleted" }]);
    await identity.exec("UPDATE quotas SET until=0");
    await directory.roster("another");
    expect(await history()).toEqual(retained);
    expect(await quotas()).toEqual([{ bucket: "membership-history" }]);
  } finally {
    await local.dispose();
  }
});
