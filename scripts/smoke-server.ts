import { Miniflare, Response as LocalResponse } from "miniflare";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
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

const server = resolve("dist/ssr");
const files = await readdir(server, { recursive: true });

const modules = await Promise.all(
  files
    .filter((file) => file.endsWith(".js"))
    .map(
      async (file) =>
        [file, { type: "esm", contents: await readFile(join(server, file), "utf8") }] as const,
    ),
);

const local = new Miniflare({
  host: "127.0.0.1",
  port: development ? 5173 : 4173,
  resourcePersistencePath: development ? resolve(".local") : undefined,
  workers: [
    {
      config: {
        name: "sidebar",
        compatibilityDate: "2026-12-08",
        compatibilityFlags: ["nodejs_compat"],
        manifest: {
          mainModule: "index.js",
          modulesRoot: server,
          modules: Object.fromEntries(modules),
        },
        env: {
          IDENTITY: { type: "d1", id: "sidebar-identity" },
          SIDEBAR_HANDLE: { type: "text", value: "avery" },
          SIDEBAR_OWNER: { type: "text", value: "avery@sidebar.test" },
          SIDEBAR_ORIGIN: {
            type: "text",
            value: "http://127.0.0.1:" + (development ? "5173" : "4173"),
          },
          PILOT_SECRET: { type: "text", value: secret },
          MAILBOX: {
            type: "fetcher",
            handler: async (request) => {
              const handle = new URL(request.url).pathname.slice(1);

              if (!/^[a-z][a-z0-9-]{0,31}(\.invite)?$/.test(handle))
                return new LocalResponse(null, { status: 400 });
              await writeFile(join(mailbox, handle), await request.text(), { mode: 0o600 });

              return new LocalResponse(null, { status: 204 });
            },
          },
          LOCAL_AGENT_KEYS: { type: "text", value: keys },
          APP_STAGE: { type: "text", value: "development" },
          WORKSPACES: { type: "durable-object", worker: "sidebar", exportName: "Workspace" },
        },
        exports: { Workspace: { type: "durable-object", storage: "sqlite" } },
        assets: {
          directory: resolve("dist/client"),
          hasUserWorker: true,
          runWorkerFirst: [
            "/api/*",
            "/mcp",
            "/.well-known/*",
            "/connect",
            "/consent",
            "/pilot",
            "/pilot/*",
          ],
        },
      },
    },
  ],
});

const url = await local.ready;

const identity = await local.getD1Database("IDENTITY", "sidebar");

for (const path of (await readdir("migrations")).sort()) {
  if (path.endsWith(".sql")) await identity.exec(await readFile(join("migrations", path), "utf8"));
}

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
