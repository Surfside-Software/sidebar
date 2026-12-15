import { Effect, Schema } from "effect";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Origin } from "../../scripts/grant.ts";
import { ClientFailure, invalid, unavailable } from "./failure.ts";
import { configureHooks, detect, hookChoices } from "./harness.ts";
import { install } from "./install.ts";
import { service } from "./service.ts";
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

const confirm = (question: string) =>
  Effect.tryPromise({
    try: async () => /^y(es)?$/i.test(await ask(question + " [y/N] ")),
    catch: () => invalid("Setup cancelled."),
  });

/** The profile name is local. Only the installation's browser can grant access. */
export const setup = (
  profile: Selection,
  server: string,
  json: boolean,
  notices: string,
  login: boolean,
) =>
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

    if (notices) yield* hookChoices(notices);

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

    const installed = yield* install(profile);
    const harnesses = detect();
    const interactive = !json && process.stdin.isTTY && process.stdout.isTTY;
    let choices = notices;

    if (!choices && interactive) {
      const selected = [];

      for (const name of ["codex", "claude"] as const) {
        if (
          harnesses[name].installed &&
          (yield* confirm("Enable prompt notices for sidebar " + name + " sessions?"))
        )
          selected.push(name);
      }

      choices = selected.join(",");
    }

    const enabled = choices ? yield* configureHooks(profile, choices) : [];

    const start =
      login ||
      (interactive &&
        (yield* confirm(
          "Install a login service for this profile? Wake stays off until configured.",
        )));

    if (start) yield* service(profile, "install");

    return {
      profile: profile.name,
      server: base,
      installed,
      harnesses,
      hooks: enabled,
      service: !!start,
    };
  });
