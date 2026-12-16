import {
  Log,
  LogLevel,
  Miniflare,
  type MiniflareOptions,
  type MiniflareFetcherBinding,
} from "miniflare";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { hosted, type Signup, workerRoutes } from "../src/hosting.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

type Settings = {
  origin: string;
  turnstileSiteKey?: string;
  turnstileSecret?: string;
  outboundService?: MiniflareFetcherBinding;
  webhookUrls?: string;
  oauthRedirectHosts?: string;
  secret: string;
  owner: string;
  handle: string;
  port?: number;
  directory?: string | undefined;
} & (
  | { stage: "development"; keys: string; mailbox: MiniflareFetcherBinding }
  | {
      stage: "standalone";
      signup?: typeof Signup.Type;
      from: string;
      mailbox: MiniflareFetcherBinding;
    }
  | { stage: "staging" | "production"; from: string; outbox: string }
);

/** Load the built Worker with only the bindings appropriate for this installation. */
export async function runtimeOptions(settings: Settings) {
  const server = join(root, "dist/ssr");
  const files = await readdir(server, { recursive: true });

  const modules = await Promise.all(
    files
      .filter((file) => file.endsWith(".js"))
      .map(
        async (file) =>
          [
            file.replaceAll("\\", "/"),
            { type: "esm", contents: await readFile(join(server, file), "utf8") },
          ] as const,
      ),
  );

  const text = (value: string) => ({ type: "text" as const, value });

  return {
    host: "127.0.0.1",
    enableDevRegistry: false,
    cf: false,
    port: settings.port ?? 0,
    log: new Log(LogLevel.NONE),
    resourcePersistencePath: settings.directory,
    resourceTmpPath: "outbox" in settings ? settings.outbox : undefined,
    workers: [
      {
        dev: { outboundService: settings.outboundService },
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
            ASSETS: { type: "assets" },
            IDENTITY: { type: "d1", id: "sidebar-identity" },
            WORKSPACES: { type: "durable-object", worker: "sidebar", exportName: "Workspace" },
            APP_STAGE: text(settings.stage),
            SIDEBAR_WEBHOOK_URLS: text(settings.webhookUrls ?? ""),
            SIDEBAR_OAUTH_REDIRECT_HOSTS: text(settings.oauthRedirectHosts ?? ""),
            SIDEBAR_TURNSTILE_SITE_KEY: text(settings.turnstileSiteKey ?? ""),
            SIDEBAR_TURNSTILE_SECRET: text(settings.turnstileSecret ?? ""),
            SIDEBAR_HANDLE: text(settings.handle),
            SIDEBAR_SIGNUP: text(
              "outbox" in settings
                ? hosted[settings.stage].signup
                : settings.stage === "standalone"
                  ? (settings.signup ?? "invite")
                  : "invite",
            ),
            SIDEBAR_OWNER: text(settings.owner),
            SIDEBAR_ORIGIN: text(settings.origin),
            PILOT_SECRET: text(settings.secret),
            ...(settings.stage === "development"
              ? { LOCAL_AGENT_KEYS: text(settings.keys) }
              : { SIDEBAR_FROM: text(settings.from) }),
            ...("outbox" in settings
              ? { MAIL: { type: "send-email", allowedSenderAddresses: [settings.from] } }
              : { MAILBOX: settings.mailbox }),
          },
          exports: { Workspace: { type: "durable-object", storage: "sqlite" } },
          assets: {
            directory: join(root, "dist/client"),
            hasUserWorker: true,
            runWorkerFirst: settings.stage === "production" || workerRoutes,
          },
        },
      },
    ],
  } satisfies MiniflareOptions;
}

export async function startRuntime(settings: Settings) {
  const local = new Miniflare(await runtimeOptions(settings));

  try {
    await local.ready;
    const identity = await local.getD1Database("IDENTITY", "sidebar");
    await identity.exec("CREATE TABLE IF NOT EXISTS schema_history (filename TEXT PRIMARY KEY)");

    for (const path of (await readdir(join(root, "migrations"))).sort()) {
      if (!path.endsWith(".sql")) continue;

      if (
        await identity.prepare("SELECT 1 FROM schema_history WHERE filename=?").bind(path).first()
      )
        continue;
      const sql = await readFile(join(root, "migrations", path), "utf8");
      await identity.exec(sql);
      await identity.prepare("INSERT INTO schema_history VALUES (?)").bind(path).run();
    }

    return { local, identity };
  } catch (error) {
    await local.dispose();
    throw error;
  }
}
