import { Option, Schema } from "effect";
import { Response as LocalResponse } from "miniflare";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { Email, TestEmail } from "../src/directory.ts";
import { Name } from "../src/inbox.ts";
import { gateway } from "./gateway.ts";
import { startRuntime } from "./runtime.ts";

const address = Email.check(Schema.makeFilter((value) => !Schema.is(TestEmail)(value)));

const secureUrl = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);

    return (
      !!url &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
    );
  }),
);

const Config = Schema.Struct({
  SIDEBAR_ORIGIN: secureUrl.check(Schema.makeFilter((value) => new URL(value).origin === value)),
  SIDEBAR_SECRET: Schema.String.check(Schema.isMinLength(32)),
  SIDEBAR_OWNER: address,
  SIDEBAR_HANDLE: Name,
  SIDEBAR_FROM: address,
  SIDEBAR_MAIL_URL: secureUrl,
  SIDEBAR_MAIL_TOKEN: Schema.String.check(Schema.isMinLength(1)),
});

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
  const { local } = await startRuntime({
    stage: "standalone",
    directory,
    origin: config.SIDEBAR_ORIGIN,
    owner: config.SIDEBAR_OWNER,
    handle: config.SIDEBAR_HANDLE,
    from: config.SIDEBAR_FROM,
    secret: config.SIDEBAR_SECRET,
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
  });

  try {
    const server = await gateway(local, config.SIDEBAR_ORIGIN, port, bind);

    return async () => {
      const closed = once(server, "close");
      server.close();
      await closed;
      await local.dispose();
    };
  } catch (error) {
    await local.dispose();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077);
  const config = Schema.decodeUnknownOption(Config)(process.env);

  if (Option.isNone(config)) {
    console.error("Check the Sidebar origin, owner, handle, signing secret and email settings.");
    process.exitCode = 1;
  } else {
    await standalone(config.value, "/data", 8787, "0.0.0.0")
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
