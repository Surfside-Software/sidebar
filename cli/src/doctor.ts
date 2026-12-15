import { Effect } from "effect";
import { existsSync } from "node:fs";
import { detect, hooks } from "./harness.ts";
import { inspect } from "./inspect.ts";
import type { Selection } from "./profiles.ts";

/** Report actual reachability without showing grants, installation paths or inbox contents. */
export const doctor = (profile: Selection) =>
  Effect.gen(function* () {
    const connection = yield* inspect(profile).pipe(
      Effect.match({
        onSuccess: () => "connected",
        onFailure: (error) => (error.code === "NotConnected" ? "not paired" : "offline or revoked"),
      }),
    );

    return {
      connection,
      installed: existsSync(profile.bin),
      hooks: yield* hooks(profile),
      harnesses: detect(),
    };
  });
