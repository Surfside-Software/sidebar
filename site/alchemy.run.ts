import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Match } from "effect";

export default Alchemy.Stack(
  "sidebar-site",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    const domain = yield* Match.value(stage).pipe(
      // sidebar.run and www.sidebar.run are attached to the production Worker outside Alchemy,
      // because the deploy profile can't attach domains on that zone. See docs/deployment.md.
      Match.when("production", () => Effect.succeed(null)),
      Match.when("staging", () => Effect.succeed("site-staging.sidebar.run")),
      Match.when("development", () => Effect.succeed(null)),
      Match.orElse(() => Effect.die(new Error(`Unknown deployment stage: ${stage}`))),
    );

    const site = yield* Cloudflare.Website.SvelteKit("Website", {
      domain,
      compatibility: { date: "2026-10-14", flags: ["nodejs_compat"] },
      memo: {
        include: [
          "src/**",
          "static/**",
          "../docs/*.md",
          "_headers",
          "package.json",
          "pnpm-lock.yaml",
          "vite.config.ts",
          "tsconfig.json",
        ],
      },
    });

    return { url: site.url };
  }),
);
