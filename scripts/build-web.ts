import { make } from "@alchemy.run/frontend-frameworks/effect-ui";
import { makeEffectUICloudflareTarget } from "@alchemy.run/frontend-frameworks/effect-ui/cloudflare";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

const output = await Effect.runPromise(
  Effect.gen(function* () {
    const framework = yield* make({
      target: makeEffectUICloudflareTarget({
        main: "src/worker.ts",
        compatibilityDate: "2026-12-08",
        compatibilityFlags: ["nodejs_compat"],
      }),
    });

    return yield* framework.build();
  }).pipe(Effect.provide(NodeServices.layer)),
);

console.log(
  "Built Cloudflare assets",
  output.clientDirectory,
  output.serverModules?.map((m) => m.name),
);
