#!/usr/bin/env bun
import packageJson from "../package.json" with { type: "json" };

const args = process.argv.slice(2);

// Short-lived hooks should not initialize terminal services, OAuth discovery or MCP.
if (args.length === 1 && args[0] === "--version") {
  console.log(packageJson.version);
} else if (args.length === 1 && args[0] === "--local-acp-peer") {
  const { localPeer } = await import("./responder/peer.ts");
  await localPeer().catch(() => {
    process.exitCode = 1;
  });
} else if (
  args[0] === "hook" &&
  (args.length === 1 || (args.length === 3 && args[1] === "--profile"))
) {
  const { installationPaths, select } = await import("./profiles.ts");
  const { ClientFailure } = await import("./failure.ts");
  const paths = installationPaths();

  if (!(paths instanceof ClientFailure)) {
    const profile = select(paths, args[2] ?? "work");

    if (!(profile instanceof ClientFailure)) {
      const { Effect } = await import("effect");
      const { hook } = await import("./hook.ts");
      await Effect.runPromise(hook(profile));
    }
  }
} else {
  const { run } = await import("./commands.ts");
  run(args);
}
