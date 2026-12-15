import { NodeRuntime, NodeStdio } from "@effect/platform-node";
import { Layer, Option, Schema } from "effect";
import { LocalClient } from "../src/inbox.ts";
import { stdio } from "./stdio.ts";
import { request } from "./workspace.ts";

const override = Schema.decodeUnknownOption(LocalClient)(process.argv[2]);

// A shared T3 registration can be launched by either host. Only fixed local profiles are available.
function profile(name: string): LocalClient {
  if (Option.isSome(override)) return override.value;

  if (/claude/i.test(name)) return "Claude Code";

  return /codex/i.test(name) ? "Codex" : "T3 Code";
}

const server = stdio(
  (name, operation) => request(profile(name), operation),
  !process.argv.includes("--pilot"),
).pipe(Layer.provide(NodeStdio.layer));

NodeRuntime.runMain(Layer.launch(server), { disableErrorReporting: true });
