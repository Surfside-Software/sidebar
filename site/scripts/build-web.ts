import { make } from "@alchemy.run/frontend-frameworks/sveltekit";
import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

const output = await Effect.runPromise(
  Effect.gen(function* () {
    const framework = yield* make({
      compatibilityDate: "2026-10-14",
      compatibilityFlags: ["nodejs_compat"],
    });

    return yield* framework.build();
  }).pipe(Effect.provide(NodeServices.layer)),
);

console.log(`Built Cloudflare assets: ${output.clientDirectory ?? "none"}`);
