import { promptHook } from "./prompt-hook.ts";
import { Effect, Option, Schema } from "effect";
import { Operation } from "../src/agents.ts";
import { LocalClient } from "../src/inbox.ts";
import { request } from "./workspace.ts";

const client = Schema.decodeUnknownOption(LocalClient)(process.argv[2]);

if (Option.isSome(client)) {
  await Effect.runPromise(promptHook(request(client.value, Operation.cases.Notices.make({}))));
}
