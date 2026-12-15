import { Effect, Option, Redacted, Schema } from "effect";
import { existsSync } from "node:fs";
import { bearer } from "../../scripts/grant.ts";
import { Operation } from "../../src/agents.ts";
import { person } from "../../src/exchange.ts";
import { Address, Person } from "../../src/inbox.ts";
import { DirectoryAgentView, OwnAgentView, ViewerSnapshot } from "../../src/view.ts";
import { request } from "./client.ts";
import { unavailable } from "./failure.ts";
import { detect, hooks } from "./harness.ts";
import { describeProfile, type Selection } from "./profiles.ts";
import { readConsent } from "./responder/policy.ts";
import { deliveryMode } from "./responder/receiver.ts";
import { service } from "./service.ts";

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
      wake: info.wake ?? null,
      agents: info.agents,
    };
  });

export type Status = Effect.Success<ReturnType<typeof inspect>>;

export function lines(status: Status) {
  const wake = status.wake;

  return [
    "Profile    " + status.name,
    "Server     " + status.server,
    "Workspace  " + status.workspace,
    "Agent      " + status.agent,
    "Notices    " + (status.notices ? "on" : "off"),
    "Wake       " + (wake ? wake.state + " · " + wake.reason : "off"),
    ...(wake
      ? [
          "Policy     " + wake.fingerprint.slice(0, 12) + " · " + wake.engine + " · private drafts",
          "Last 24h   " +
            wake.runs +
            " runs · " +
            wake.cents +
            "¢ reserved · " +
            wake.active +
            " active",
        ]
      : []),
  ];
}

export interface LocalWakeSummary {
  readonly configured: boolean;
  readonly integrityError?: boolean;
  readonly fingerprint?: string;
  readonly paused?: boolean;
  readonly adapter?: string;
  readonly model?: string;
  readonly sourcesCount?: number;
  readonly delivery?: string;
  readonly hasWebhook?: boolean;
}

export interface LocalMachineStatus {
  readonly binaryInstalled: boolean;
  readonly hooks: ReadonlyArray<string>;
  readonly harnesses: ReadonlyArray<string>;
  readonly serviceState: "registered" | "repair needed" | "off" | "unavailable";
  readonly localWake: LocalWakeSummary;
}

export type ViewerFetchResult =
  | { readonly kind: "ok"; readonly snapshot: ViewerSnapshot; readonly limited: boolean }
  | { readonly kind: "revoked"; readonly message: string }
  | { readonly kind: "rate_limited"; readonly message: string }
  | { readonly kind: "offline"; readonly message: string };

const parseSnapshot = Schema.decodeOption(Schema.fromJsonString(ViewerSnapshot));

/** Read local machine capabilities and wake metadata without side effects or secrets. */
export const readLocalMachineStatus = (profile: Selection) =>
  Effect.gen(function* () {
    const enabledHooks = yield* hooks(profile).pipe(Effect.orElseSucceed(() => []));
    const detected = detect();

    const harnesses: string[] = [];

    for (const [name, host] of Object.entries(detected)) {
      if (host.installed) harnesses.push(name);
    }

    const serviceState = yield* service(profile, "status").pipe(
      Effect.match({
        onSuccess: (state): LocalMachineStatus["serviceState"] =>
          state.registered ? "registered" : state.managed ? "repair needed" : "off",
        onFailure: (): LocalMachineStatus["serviceState"] => "unavailable",
      }),
    );

    const localWake = yield* Effect.tryPromise({
      try: async (): Promise<LocalWakeSummary> => {
        const consent = await readConsent(profile);

        if (!consent) return { configured: false };
        const delivery = await deliveryMode(profile, consent);

        return {
          configured: true,
          fingerprint: consent.fingerprint.slice(0, 12),
          paused: consent.paused,
          adapter: consent.policy.host.adapter,
          model: consent.policy.host.model,
          sourcesCount: consent.policy.sources.length,
          delivery,
          hasWebhook: !!consent.policy.webhook,
        };
      },
      catch: (): LocalWakeSummary => ({ configured: true, integrityError: true }),
    }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)));

    return {
      binaryInstalled: existsSync(profile.bin),
      hooks: enabledHooks,
      harnesses,
      serviceState,
      localWake,
    } satisfies LocalMachineStatus;
  });

/** Fallback for older servers that do not yet expose GET /api/v1/view. Uses read-only operations only. */
const fallbackViewerFetch = (profile: Selection) =>
  Effect.gen(function* () {
    const info = yield* request(profile, Operation.cases.Discover.make({}));
    const inbox = yield* request(profile, Operation.cases.Inbox.make({ limit: 50 }));

    const unread = yield* request(
      profile,
      Operation.cases.Inbox.make({ status: "unread", limit: 50 }),
    );

    const client = Schema.is(Address)(info.client) ? info.client : undefined;
    const owner = client && Schema.is(Person)(person(client)) ? person(client) : undefined;
    const workspace = info.workspace;

    if (!client || !owner || !workspace)
      return {
        kind: "offline",
        message: "Server returned an incomplete workspace description.",
      } satisfies ViewerFetchResult;

    const capabilitiesByAgent = new Map<string, string>();

    for (const item of info.profiles ?? []) capabilitiesByAgent.set(item.agent, item.capabilities);

    const directory: DirectoryAgentView[] = [];

    for (const agent of info.agents) {
      if (!Schema.is(Address)(agent)) continue;
      directory.push(
        DirectoryAgentView.make({
          client: agent,
          capabilities: capabilitiesByAgent.get(agent) ?? "",
        }),
      );
    }

    const ownAgents: OwnAgentView[] = [
      OwnAgentView.make({
        client,
        enabled: true,
        lastSeen: Date.now(),
        live: false,
        notices: info.preferences?.notices ?? false,
        following: info.preferences?.following ?? [],
        capabilities: info.preferences?.capabilities ?? "",
      }),
    ];

    const snapshot = ViewerSnapshot.make({
      serverTime: Date.now(),
      workspace,
      owner,
      client,
      channels: info.channels,
      people: info.people ?? [owner],
      threads: inbox.threads,
      unread: unread.threads.map((thread) => thread.id),
      ownAgents,
      directory,
      wakeRuns: [],
      wakeActivity: [],
    });

    return { kind: "ok", snapshot, limited: true } satisfies ViewerFetchResult;
  }).pipe(
    Effect.catch((error): Effect.Effect<ViewerFetchResult> => {
      if (error.message === "Access denied")
        return Effect.succeed({
          kind: "revoked",
          message: "Access denied. This grant may be revoked or removed.",
        });

      if (error.message === "Workspace limit reached")
        return Effect.succeed({
          kind: "rate_limited",
          message: "Workspace rate limit reached. Backing off refresh.",
        });

      return Effect.succeed({
        kind: "offline",
        message: "Server unreachable. Retrying automatically.",
      });
    }),
  );

/** Fetch the strictly read-only viewer snapshot without mutating presence, read state or leases. */
export const fetchViewerSnapshot = (profile: Selection): Effect.Effect<ViewerFetchResult> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: async (signal) => {
        const { key, base } = await bearer(profile.file, signal);

        const reply = await fetch(base + "/api/v1/view", {
          signal,
          method: "GET",
          redirect: "error",
          headers: {
            authorization: "Bearer " + Redacted.value(key),
            accept: "application/json",
          },
        });

        return { status: reply.status, text: await reply.text() };
      },
      catch: () => ({ status: 0, text: "" }),
    }).pipe(
      Effect.timeout("8 seconds"),
      Effect.orElseSucceed(() => ({ status: 0, text: "" })),
    );

    if (response.status === 401 || response.status === 403)
      return {
        kind: "revoked",
        message: "Access denied. This grant may be revoked or removed.",
      } satisfies ViewerFetchResult;

    if (response.status === 429)
      return {
        kind: "rate_limited",
        message: "Workspace rate limit reached. Backing off refresh.",
      } satisfies ViewerFetchResult;

    if (response.status === 404) return yield* fallbackViewerFetch(profile);

    if (response.status !== 200)
      return {
        kind: "offline",
        message: "Server unreachable. Retrying automatically.",
      } satisfies ViewerFetchResult;

    const decoded = parseSnapshot(response.text);

    if (Option.isNone(decoded))
      return {
        kind: "offline",
        message: "Received an unreadable workspace response. Retrying automatically.",
      } satisfies ViewerFetchResult;

    return { kind: "ok", snapshot: decoded.value, limited: false } satisfies ViewerFetchResult;
  });

export const loadViewerData = (profile: Selection) =>
  Effect.gen(function* () {
    const [machine, result] = yield* Effect.all(
      [readLocalMachineStatus(profile), fetchViewerSnapshot(profile)],
      { concurrency: "unbounded" },
    );

    return { machine, result };
  });
