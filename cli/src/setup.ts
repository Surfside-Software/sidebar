import { Effect, Schema } from "effect";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Origin } from "../../scripts/grant.ts";
import { ClientFailure, invalid, unavailable } from "./failure.ts";
import type { Selection } from "./profiles.ts";

export async function ask(question: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return "";
  const input = createInterface({ input: process.stdin, output: process.stdout });

  try {
    return (await input.question(question)).trim();
  } finally {
    input.close();
  }
}

/** The profile name is local. Only the installation's browser can grant access. */
export const setup = (profile: Selection, server: string, json: boolean) =>
  Effect.gen(function* () {
    const base =
      server ||
      (json
        ? ""
        : yield* Effect.tryPromise({
            try: () => ask("Sidebar server (https://…): "),
            catch: () => invalid("Use --server to select an installation."),
          }));

    if (!Schema.is(Origin)(base))
      return yield* invalid("Use --server with an HTTPS origin or loopback HTTP, without a path.");

    if (existsSync(profile.file))
      return yield* new ClientFailure({
        code: "Conflict",
        message: "Profile already exists. Choose a new --profile to keep grants separate.",
      });

    yield* Effect.tryPromise({
      try: async () => {
        const { connect } = await import("../../scripts/connect.ts");
        await connect(base, profile.file, (local) => {
          const output = json ? process.stderr : process.stdout;
          output.write("Requesting a Sidebar connection to " + base + "\n");
          output.write("Open this local address to connect Sidebar " + local + "\n");
        });
      },
      catch: () => unavailable("Could not connect Sidebar. Check the server and restart sign-in."),
    });

    return { profile: profile.name, server: base };
  });
