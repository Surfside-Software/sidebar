import { Effect, Redacted } from "effect";
import { AgentError } from "../../src/agents.ts";
import { bearer } from "../../scripts/grant.ts";
import { promptHook } from "../../scripts/prompt-hook.ts";
import type { Selection } from "./profiles.ts";

/** No SDK, terminal, prompt parsing, inference or access to the wake queue. */
export function hook(profile: Selection) {
  process.stdin.resume();

  return promptHook(
    Effect.tryPromise({
      try: async (signal) => {
        const { key, base } = await bearer(profile.file, signal);

        const result = await fetch(base + "/pilot/notices", {
          method: "POST",
          signal,
          redirect: "error",
          headers: { authorization: "Bearer " + Redacted.value(key) },
        });

        return result.ok ? result.text() : "[]";
      },
      catch: () => new AgentError({ message: "Local workspace unavailable" }),
    }),
  );
}
