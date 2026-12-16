import { startRuntime } from "./runtime.ts";
import { Response as LocalResponse } from "miniflare";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const development = process.argv.includes("--dev");

// Per-launch, per-client grants for the local stdio bridge. Never expose these to browser assets.
const keys = JSON.stringify({
  Codex: crypto.randomUUID(),
  "Claude Code": crypto.randomUUID(),
  "T3 Code": crypto.randomUUID(),
});

await mkdir(".local", { recursive: true, mode: 0o700 });

const keyPath = resolve(".local", development ? "agents.json" : "test-agents.json");
const mailbox = resolve(".local", development ? "mail" : "test-mail");

await mkdir(mailbox, { recursive: true, mode: 0o700 });

const secretFile = resolve(".local", "pilot-secret");

if (development && !existsSync(secretFile)) {
  await writeFile(secretFile, crypto.randomUUID() + crypto.randomUUID(), {
    flag: "wx",
    mode: 0o600,
  });
}

const secret = development
  ? await readFile(secretFile, "utf8")
  : crypto.randomUUID() + crypto.randomUUID();

const port = development ? 5173 : 4173;

const { local, identity } = await startRuntime({
  stage: "development",
  owner: "avery@sidebar.test",
  handle: "avery",
  secret,
  keys,
  port,
  origin: "http://127.0.0.1:" + port,
  directory: development ? resolve(".local") : undefined,
  mailbox: {
    type: "fetcher",
    handler: async (request) => {
      const handle = new URL(request.url).pathname.slice(1);

      if (!/^[a-z][a-z0-9-]{0,31}(\.(invite|connection))?$/.test(handle))
        return new LocalResponse(null, { status: 400 });
      await writeFile(join(mailbox, handle), await request.text(), { mode: 0o600 });

      return new LocalResponse(null, { status: 204 });
    },
  },
});

const url = await local.ready;

for (const who of ["avery", "sam", "maya"]) {
  await identity
    .prepare("INSERT OR IGNORE INTO members VALUES('pilot',?,?,?,'active','installation',?)")
    .bind(who + "@sidebar.test", "@" + who, who === "avery" ? "owner" : "member", Date.now())
    .run();
}

await writeFile(keyPath, keys, { mode: 0o600 });

console.log(development ? "Sidebar is running at" : "Worker smoke server ready", url.href);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void local.dispose();
  });
}
