import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Match } from "effect";

export default Alchemy.Stack(
  "sidebar-site",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    const domain = yield* Match.value(stage).pipe(
      Match.when("production", () =>
        // www is attached as an alias. A zone redirect rule, managed outside Alchemy, sends it to
        // the apex with a 301. See docs/deployment.md.
        Effect.succeed({ name: "sidebar.run", aliases: ["www.sidebar.run"] }),
      ),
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
