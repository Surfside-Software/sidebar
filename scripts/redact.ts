import { Schema } from "effect";
import { authorization, Redaction } from "../src/operator.ts";
import { Config } from "./server-config.ts";

const secret = process.env.SIDEBAR_SECRET;
const [action, origin, instance, thread, message, reason, ...extra] = process.argv.slice(2);

const command = {
  action,
  instance,
  thread,
  message,
  reason,
  timestamp: Date.now(),
  nonce: crypto.randomUUID(),
};

if (!Schema.is(Config.fields.SIDEBAR_SECRET)(secret)) {
  console.error("Set SIDEBAR_SECRET to the installation signing secret.");
  process.exitCode = 1;
} else if (
  extra.length ||
  !Schema.is(Config.fields.SIDEBAR_ORIGIN)(origin) ||
  !Schema.is(Redaction)(command)
) {
  console.error(
    "Usage: node scripts/redact.ts redact|restore ORIGIN INSTANCE THREAD MESSAGE REASON",
  );
  process.exitCode = 1;
} else {
  const body = JSON.stringify(command);

  const status = await fetch(origin + "/operator/redact", {
    method: "POST",
    headers: { authorization: authorization(secret, body), "content-type": "application/json" },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).then(
    (response) => response.status,
    () => 0,
  );

  if (status === 204) console.log("Operator action completed.");
  else {
    console.error(
      status ? "Operator request failed with HTTP " + status : "Operator request failed.",
    );
    process.exitCode = 1;
  }
}
