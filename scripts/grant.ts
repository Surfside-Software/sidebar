import { mkdir, readFile, rename, writeFile, rmdir, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Option, Redacted, Schema } from "effect";

export const base = process.argv.includes("--test-workspace")
  ? "http://127.0.0.1:4173"
  : "http://127.0.0.1:5173";

export const resource = base + "/mcp";

const directory = fileURLToPath(
  new URL(base.endsWith("4173") ? "../.local/test-grants/" : "../.local/grants/", import.meta.url),
);

const Profile = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,48}$/));

const Tokens = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_in: Schema.Finite,
});

export const Stored = Schema.Struct({
  clientId: Schema.String,
  expires: Schema.Finite,
  tokens: Tokens,
});

const parse = Schema.decodeOption(Schema.fromJsonString(Stored));
const decodeTokens = Schema.decodeOption(Schema.fromJsonString(Tokens));

/** A local profile selects the OAuth grant. Its name carries no authority on the server. */
export function profileFile(name: string | undefined) {
  if (!Schema.is(Profile)(name)) throw new Error("Choose a short profile name");

  return directory + name + ".json";
}

/** Atomically replace a private grant so prompt hooks cannot observe half a rotation. */
export async function saveGrant(file: string, clientId: string, tokens: typeof Tokens.Type) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const next = file + "." + crypto.randomUUID();
  const expires = Date.now() + tokens.expires_in * 1000;
  await writeFile(next, JSON.stringify({ clientId, expires, tokens }), { mode: 0o600, flag: "wx" });
  await rename(next, file);
}

async function read(file: string) {
  const stored = parse(await readFile(file, "utf8"));

  if (Option.isNone(stored)) throw new Error("Invalid grant");

  return stored.value;
}

const busy = Schema.is(Schema.Struct({ code: Schema.Literal("EEXIST") }));

/** The longest caller deadline is five seconds. Reclaim abandoned locks after a crash. */
async function acquire(lock: string, signal: AbortSignal) {
  while (!signal.aborted) {
    try {
      await mkdir(lock, { mode: 0o700 });

      return;
    } catch (error) {
      if (!busy(error)) throw error;
      const info = await stat(lock).catch(() => undefined);

      if (info && Date.now() - info.mtimeMs > 30_000) {
        await rmdir(lock).catch(() => undefined);
      } else await delay(30, undefined, { signal });
    }
  }

  signal.throwIfAborted();
}

/** Serialize refresh across the stdio adapter and any simultaneous prompt hooks. */
export async function bearer(profile: string | undefined, signal: AbortSignal) {
  const file = profileFile(profile);
  const stored = await read(file);

  if (stored.expires > Date.now() + 30000) return Redacted.make(stored.tokens.access_token);
  const lock = file + ".lock";
  await acquire(lock, signal);

  try {
    const current = await read(file);

    if (current.expires > Date.now() + 30000) return Redacted.make(current.tokens.access_token);

    const response = await fetch(base + "/api/auth/oauth2/token", {
      signal,
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: current.clientId,
        refresh_token: current.tokens.refresh_token,
        resource,
      }),
    });

    const tokens = decodeTokens(await response.text());

    if (!response.ok || Option.isNone(tokens)) throw new Error("Sign in again");
    await saveGrant(file, current.clientId, tokens.value);

    return Redacted.make(tokens.value.access_token);
  } finally {
    await rmdir(lock);
  }
}
