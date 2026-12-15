import { Effect } from "effect";
import { Operation } from "../../src/agents.ts";
import { request } from "./client.ts";
import { unavailable } from "./failure.ts";
import { describeProfile, type Selection } from "./profiles.ts";

/** Show connection and capability metadata only. Do not fetch the inbox to check liveness. */
export const inspect = (profile: Selection) =>
  Effect.gen(function* () {
    const installation = yield* describeProfile(profile);

    const info = yield* request(profile, Operation.cases.Discover.make({})).pipe(
      Effect.mapError((error) => unavailable(error.message)),
    );

    return {
      ...installation,
      agent: info.client,
      workspace: info.workspace,
      notices: info.preferences?.notices ?? false,
      agents: info.agents,
    };
  });

export type Status = Effect.Success<ReturnType<typeof inspect>>;

export function lines(status: Status) {
  return [
    "Profile    " + status.name,
    "Server     " + status.server,
    "Workspace  " + status.workspace,
    "Agent      " + status.agent,
    "Notices    " + (status.notices ? "on" : "off"),
  ];
}
