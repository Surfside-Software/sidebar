import { Effect } from "effect";
import { WakeAction, WakeResult, wakeInfo } from "../../../src/wake.ts";
import { ClientFailure, invalid, unavailable } from "../failure.ts";
import type { Selection } from "../profiles.ts";
import { connection } from "./delivery.ts";
import { Stopped } from "./draft.ts";
import { runHost } from "./engine.ts";
import { deliveryMode } from "./receiver.ts";
import {
  forgetConsent,
  installedConsent,
  locked,
  propose,
  readConsent,
  saveConsent,
  sources,
  summary,
} from "./policy.ts";

const action = WakeAction.cases;

export type Setting = "enable" | "disable" | "pause" | "resume" | "status" | "probe";

export const manage = (profile: Selection, setting: Setting, path: string, accept: boolean) =>
  Effect.tryPromise({
    try: (signal) =>
      locked(profile, "policy", async () => {
        if (setting === "enable" || setting === "probe") {
          if (!path || (setting === "enable" && !accept))
            throw invalid(
              "Choose an absolute --policy file. Enabling wake also requires --consent.",
            );

          const proposal = await propose(profile, path).catch(() => {
            throw invalid(
              "Check your grant, policy and source files. Use absolute paths to ordinary text files.",
            );
          });

          const current = await readConsent(profile);

          if (setting === "enable" && current && current.fingerprint !== proposal.fingerprint)
            throw invalid("Disable the old policy before proposing another.");
          const record = current?.fingerprint === proposal.fingerprint ? current : proposal;
          const channel = connection(profile, record);
          await channel.negotiate(signal);
          await runHost(record.policy.host, AbortSignal.any([signal, AbortSignal.timeout(30000)]));

          if (setting === "probe")
            return {
              state: "supported",
              adapter: record.policy.host.adapter,
              policy: record.fingerprint.slice(0, 12),
              message: "Protocol and isolation checks passed. No model was called.",
            };

          // Save before the request so losing the enrollment response never loses the device key.
          if (!current) await saveConsent(profile, record);

          const result = await channel.wake(
            action.Enroll.make({ key: record.key, policy: summary(record) }),
            signal,
          );

          if (!WakeResult.guards.State(result) || !result.status)
            throw unavailable("Approval failed.");
          const code = record.fingerprint.slice(0, 12);

          return {
            ...wakeInfo(result.status),
            policy: code,
            localPaused: record.paused,
            message:
              result.status.state === "pending"
                ? "Compare policy " +
                  code +
                  " in Sidebar under Filters and tools → Connections. Approve wake there to allow private drafts."
                : "Policy " + code + " already installed. Run sidebar wake status.",
          };
        }

        if (setting === "status" && !(await readConsent(profile)))
          return { state: "off", message: "Wake is off on this machine." };
        const record = await installedConsent(profile);
        const { key } = record;
        const channel = connection(profile, record);

        if (setting === "disable") {
          await forgetConsent(profile);

          const confirmed = await channel.wake(action.Disable.make({ key }), signal).then(
            () => true,
            () => false,
          );

          return {
            state: "off",
            confirmed,
            message: confirmed
              ? "Wake disabled."
              : "Local wake is off. Check the remote policy in Connections.",
          };
        }

        if (setting === "pause") {
          await saveConsent(profile, { ...record, paused: true });

          const confirmed = await channel.wake(action.Pause.make({ key }), signal).then(
            () => true,
            () => false,
          );

          return {
            state: "paused",
            confirmed,
            message: confirmed
              ? "Wake paused."
              : "Paused locally. Check the remote policy in Connections.",
          };
        }

        if (setting === "resume") await sources(record);

        const result = await channel.wake(
          setting === "resume" ? action.Resume.make({ key }) : action.Status.make({ key }),
          signal,
        );

        if (!WakeResult.guards.State(result) || !result.status)
          throw unavailable("No active policy.");

        if (setting === "resume") await saveConsent(profile, { ...record, paused: false });
        const localPaused = setting === "status" && record.paused;
        const delivery = await deliveryMode(profile, record);

        return {
          ...wakeInfo(result.status),
          localPaused,
          delivery,
          message:
            "Wake " +
            (localPaused ? "paused locally" : result.status.state + " · " + result.status.reason) +
            " · " +
            result.status.runs +
            " runs · " +
            result.status.cents +
            "¢ reserved in 24 hours. Delivery via " +
            delivery +
            ".",
        };
      }),
    catch: (error) =>
      error instanceof ClientFailure
        ? error
        : error instanceof Stopped
          ? unavailable(error.reason + ". The inbox remains available.")
          : unavailable("Cannot manage this wake policy. Check Sidebar and the local files."),
  });
