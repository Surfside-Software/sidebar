import { Option, Schema } from "effect";
import { Response as LocalResponse } from "miniflare";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { address, Config } from "./server-config.ts";
import { openVolume } from "./storage.ts";
import { gateway } from "./gateway.ts";
import { startRuntime } from "./runtime.ts";

const parseMail = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({
      to: address,
      subject: Schema.String,
      text: Schema.String,
    }),
  ),
);

export async function standalone(
  config: typeof Config.Type,
  directory: string,
  port: number,
  bind: string,
) {
  const release = await openVolume(directory, config.SIDEBAR_SECRET, config.SIDEBAR_ORIGIN);

  const { local, identity } = await startRuntime({
    stage: "standalone",
    directory,
    origin: config.SIDEBAR_ORIGIN,
    owner: config.SIDEBAR_OWNER,
    handle: config.SIDEBAR_HANDLE,
    turnstileSiteKey: config.SIDEBAR_TURNSTILE_SITE_KEY ?? "",
    turnstileSecret: config.SIDEBAR_TURNSTILE_SECRET ?? "",
    signup: config.SIDEBAR_SIGNUP ?? "invite",
    from: config.SIDEBAR_FROM,
    secret: config.SIDEBAR_SECRET,
    webhookUrls: config.SIDEBAR_WEBHOOK_URLS ?? "",
    oauthRedirectHosts: config.SIDEBAR_OAUTH_REDIRECT_HOSTS ?? "",
    mailbox: {
      type: "fetcher",
      async handler(request) {
        if (request.method !== "POST" || request.url !== "https://mail.invalid/send")
          return new LocalResponse(null, { status: 400 });
        const letter = parseMail(await request.text());

        if (Option.isNone(letter)) return new LocalResponse(null, { status: 400 });

        const sent = await fetch(config.SIDEBAR_MAIL_URL, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(8000),
          headers: {
            authorization: "Bearer " + config.SIDEBAR_MAIL_TOKEN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ from: config.SIDEBAR_FROM, ...letter.value }),
        })
          .then(async (response) => {
            await response.body?.cancel();

            return response.ok;
          })
          .catch(() => false);

        return new LocalResponse(null, { status: sent ? 204 : 502 });
      },
    },
  }).catch((error) => {
    release();
    throw error;
  });

  try {
    const server = await gateway(local, config.SIDEBAR_ORIGIN, port, bind, async () => {
      await identity.prepare("SELECT 1").first();
    });

    return async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
      await local.dispose().finally(release);
    };
  } catch (error) {
    await local.dispose().finally(release);
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  const config = Schema.decodeUnknownOption(Config)(process.env);
  const container = process.argv[2] === "--container";
  const data = container ? "/data" : process.argv[2];
  const port = container ? 8787 : Number(process.argv[3]);

  if (Option.isNone(config) || !data || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(
      "Check the Sidebar origin, owner, handle, signup mode, signing secret and email settings.",
    );
    process.exitCode = 1;
  } else {
    await standalone(config.value, data, port, container ? "0.0.0.0" : "127.0.0.1")
      .then((stop) => {
        let stopping = false;

        const close = () => {
          if (!stopping) {
            stopping = true;
            void stop();
          }
        };

        process.once("SIGTERM", close);
        process.once("SIGINT", close);
        console.log("Sidebar ready.");
      })
      .catch(() => {
        console.error("Could not start Sidebar. Check storage and runtime configuration.");
        process.exitCode = 1;
      });
  }
}
