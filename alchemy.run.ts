import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect, Layer, Redacted } from "effect";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { hosted, Signup, workerRoutes, type HostedStage } from "./src/hosting.ts";

/** One hosted installation. Never publish the demo, a development URL or previews. */
const site = (stage: HostedStage, widget?: Cloudflare.Turnstile.Widget) => {
  const { domain, sender } = hosted[stage];
  const from = "login@" + sender;

  return Cloudflare.Website.EffectUI("Website", {
    main: "src/worker.ts",
    domain:
      stage === "production"
        ? { name: domain, aliases: [hosted.production.alias], redirects: ["www.sidebar.run"] }
        : domain,
    workersDev: { enabled: false, previewsEnabled: false },
    assets: { runWorkerFirst: stage === "production" || workerRoutes },
    env: {
      IDENTITY: Cloudflare.D1.Database("Identity", { migrations: "./migrations" }),
      WORKSPACES: Cloudflare.DurableObject("Workspace"),
      MAIL: Cloudflare.Email.SendEmail("MAIL", { allowedSenderAddresses: [from] }),
      APP_STAGE: Alchemy.Stage,
      SIDEBAR_SIGNUP:
        stage === "production"
          ? Config.schema(Signup, "SIDEBAR_SIGNUP").pipe(Config.withDefault(hosted[stage].signup))
          : hosted[stage].signup,
      SIDEBAR_TURNSTILE_SITE_KEY:
        widget?.sitekey ?? Config.String("SIDEBAR_TURNSTILE_SITE_KEY").pipe(Config.withDefault("")),
      SIDEBAR_TURNSTILE_SECRET:
        widget?.secret ??
        Config.Redacted("SIDEBAR_TURNSTILE_SECRET").pipe(Config.withDefault(Redacted.make(""))),
      SIDEBAR_OWNER: Config.Redacted("SIDEBAR_OWNER"),
      SIDEBAR_HANDLE: Config.String("SIDEBAR_HANDLE").pipe(Config.withDefault("owner")),
      SIDEBAR_FROM: from,
      SIDEBAR_OAUTH_REDIRECT_HOSTS: Config.String("SIDEBAR_OAUTH_REDIRECT_HOSTS").pipe(
        Config.withDefault(""),
      ),
      SIDEBAR_WEBHOOK_URLS: Config.Redacted("SIDEBAR_WEBHOOK_URLS").pipe(
        Config.withDefault(Redacted.make("")),
      ),
      SIDEBAR_ORIGIN: "https://" + domain,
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
};

/** Runtime binding types inferred from the infrastructure declaration. */
export type WebsiteEnv = Cloudflare.InferEnv<ReturnType<typeof site>>;

export default Alchemy.Stack(
  "sidebar",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie),
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;

    if (stage !== "staging" && stage !== "production") {
      return yield* Effect.die(new Error(`Unknown deployment stage: ${stage}`));
    }

    const zone = Cloudflare.Zone.Zone.lookup({ name: "sidebar.run" });

    const mail = yield* Cloudflare.Email.SendingSubdomain("Mail", {
      zoneId: zone.zoneId,
      name: hosted[stage].sender,
      previewEnabled: false,
    });

    const widget =
      stage === "production"
        ? yield* Cloudflare.Turnstile.Widget("SignIn", {
            mode: "managed",
            domains: [hosted.production.domain, hosted.production.alias],
          })
        : undefined;

    yield* site(stage, widget);

    return { url: "https://" + hosted[stage].domain, senderReady: mail.enabled };
  }),
);
