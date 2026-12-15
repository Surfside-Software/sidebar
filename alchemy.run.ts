import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect, Layer, Redacted } from "effect";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { delivery, workerRoutes } from "./src/hosting.ts";

const from = "login@" + delivery.sender;

/** A single invite-only stage. Never publish the demo, a development URL or previews. */
export const Website = Cloudflare.Website.EffectUI("Website", {
  main: "src/worker.ts",
  domain: delivery.staging,
  workersDev: { enabled: false, previewsEnabled: false },
  assets: { runWorkerFirst: workerRoutes },
  env: {
    IDENTITY: Cloudflare.D1.Database("Identity", { migrations: "./migrations" }),
    WORKSPACES: Cloudflare.DurableObject("Workspace"),
    MAIL: Cloudflare.Email.SendEmail("MAIL", { allowedSenderAddresses: [from] }),
    APP_STAGE: Alchemy.Stage,
    SIDEBAR_OWNER: Config.Redacted("SIDEBAR_OWNER"),
    SIDEBAR_HANDLE: Config.String("SIDEBAR_HANDLE").pipe(Config.withDefault("owner")),
    SIDEBAR_FROM: from,
    SIDEBAR_WEBHOOK_URLS: Config.Redacted("SIDEBAR_WEBHOOK_URLS").pipe(
      Config.withDefault(Redacted.make("")),
    ),
    SIDEBAR_ORIGIN: "https://" + delivery.staging,
    PILOT_SECRET: Config.Redacted("SIDEBAR_SECRET"),
  },
  compatibility: { date: "2026-12-08", flags: ["nodejs_compat"] },
  observability: { enabled: false },
  memo: {
    include: [
      "src/**",
      "index.html",
      "public/**",
      "pnpm-lock.yaml",
      "package.json",
      "vite.config.ts",
      "tsconfig.json",
    ],
  },
});

/** Runtime binding types inferred from the infrastructure declaration. */
export type WebsiteEnv = Cloudflare.InferEnv<typeof Website>;

export default Alchemy.Stack(
  "sidebar",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie),
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    if (stage !== "staging") {
      return yield* Effect.die(new Error(`Unknown deployment stage: ${stage}`));
    }

    const zone = Cloudflare.Zone.Zone.lookup({ name: "sidebar.run" });

    const mail = yield* Cloudflare.Email.SendingSubdomain("Mail", {
      zoneId: zone.zoneId,
      name: delivery.sender,
      previewEnabled: false,
    });

    yield* Website;

    return { url: "https://" + delivery.staging, senderReady: mail.enabled };
  }),
);
