import { Miniflare } from "miniflare";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const development = process.argv.includes("--dev");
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
          APP_STAGE: { type: "text", value: "development" },
          WORKSPACES: { type: "durable-object", worker: "sidebar", exportName: "Workspace" },
        },
        exports: { Workspace: { type: "durable-object", storage: "sqlite" } },
        assets: {
          directory: resolve("dist/client"),
          hasUserWorker: true,
          runWorkerFirst: ["/api/*"],
        },
      },
    },
  ],
});

const url = await local.ready;

console.log(development ? "Sidebar is running at" : "Worker smoke server ready", url.href);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void local.dispose();
  });
}
