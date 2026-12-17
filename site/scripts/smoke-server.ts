import { Miniflare } from "miniflare";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const serverDirectory = resolve("dist/server");

const modules = (await readdir(serverDirectory, { recursive: true })).flatMap((file) =>
  file.endsWith(".js") && file !== "index.js"
    ? [{ type: "ESModule" as const, path: join(serverDirectory, file) }]
    : [],
);

const local = new Miniflare({
  host: "127.0.0.1",
  port: 4173,
  modules: [{ type: "ESModule", path: join(serverDirectory, "index.js") }, ...modules],
  compatibilityDate: "2026-07-30",
  compatibilityFlags: ["nodejs_compat"],
  assets: {
    directory: resolve(".svelte-kit/cloudflare"),
    binding: "ASSETS",
    routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
  },
});

try {
  await local.ready;
  console.log("Worker smoke server ready");
} catch (error) {
  await local.dispose();
  throw error;
}

let closing = false;

const close = async () => {
  if (closing) return;
  closing = true;
  await local.dispose();
};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void close().then(() => process.exit(0));
  });
}
