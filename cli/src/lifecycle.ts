import { Effect } from "effect";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { ClientFailure, invalid, storage } from "./failure.ts";
import { configureHooks } from "./harness.ts";
import { removeBinary } from "./install.ts";
import { missing, profiles, select, type Selection } from "./profiles.ts";
import { forgetConsent, locked } from "./responder/policy.ts";
import { service } from "./service.ts";

/** Global removal is explicit and never erases a profile, revokes a grant or edits a user's harness files. */
export const uninstall = (profile: Selection, all: boolean) =>
  Effect.gen(function* () {
    if (!all)
      return yield* invalid(
        "Use --all to remove Sidebar login services, hook settings and the installed executable. Grants are retained.",
      );

    const grants = yield* profiles(profile);

    const names = yield* Effect.tryPromise({
      try: async () =>
        readdir(join(profile.root, "profiles")).catch((error) => {
          if (missing(error)) return [];
          throw error;
        }),
      catch: storage,
    });

    for (const name of new Set([...names, ...grants.map((entry) => entry.name)])) {
      const target = select(profile, name);

      if (target instanceof ClientFailure) return yield* target;
      yield* Effect.tryPromise({
        try: () => locked(target, "policy", () => forgetConsent(target)),
        catch: storage,
      });
      yield* service(target, "remove");
      yield* configureHooks(target, "none");
    }

    const removed = yield* removeBinary(profile);

    return { removed, grants: "retained" };
  });
