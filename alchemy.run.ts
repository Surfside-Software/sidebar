import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect } from "effect";

/** The demo uses a single local workspace. Production access stays gated on auth. */
export const Website = Cloudflare.Website.EffectUI("Website", {
  main: "src/worker.ts",
  assets: {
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
  env: {
    IDENTITY: Cloudflare.D1.Database("Identity"),
    WORKSPACES: Cloudflare.DurableObject("Workspace"),
    APP_STAGE: Alchemy.Stage,
  },
  compatibility: { date: "2026-12-08", flags: ["nodejs_compat"] },
  observability: { enabled: true },
  memo: {
    include: [
      "src/**",
      "index.html",
      "public/**",
      "pnpm-lock.yaml",
      "package.json",
      "vite.config.ts",
      "tsconfig.json",
    ],
  },
});

/** Runtime binding types inferred from the infrastructure declaration. */
export type WebsiteEnv = Cloudflare.InferEnv<typeof Website>;

export default Alchemy.Stack(
  "sidebar",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    if (!["development", "staging", "production"].includes(stage)) {
      return yield* Effect.die(new Error(`Unknown deployment stage: ${stage}`));
    }

    const site = yield* Website;

    return { url: site.url };
  }),
);
