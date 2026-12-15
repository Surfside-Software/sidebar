import { Schema } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { readGrant } from "../../../scripts/grant.ts";
import { Label } from "../../../src/inbox.ts";
import { Endpoint } from "../../../src/events.ts";
import { binding, Rules, type PolicySummary } from "../../../src/wake.ts";
import { ClientFailure, invalid } from "../failure.ts";
import { missing, writePrivate, type Selection } from "../profiles.ts";

const absolute = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) => isAbsolute(value) && !value.includes("\0")),
);

const Source = Schema.Struct({ title: Label, path: absolute });
const model = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,95}$/));
const port = Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 }));

const image = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/));

const Host = Schema.Union([
  Schema.Struct({ adapter: Schema.Literal("local"), model, port }),
  Schema.Struct({
    adapter: Schema.Literals(["opencode", "codex-acp", "claude-agent-acp"]),
    model,
    port,
    image,
  }),
  Schema.Struct({
    adapter: Schema.Literal("t3"),
    model,
    port,
    image,
    providerModel: Schema.optionalKey(model),
  }),
]);

export type Host = typeof Host.Type;

const Webhook = Schema.Struct({
  port,
  url: Endpoint.check(
    Schema.makeFilter((value) => {
      const parsed = URL.parse(value);

      return (
        !!parsed &&
        parsed.href === value &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash &&
        !parsed.search &&
        (parsed.protocol === "https:" ||
          (parsed.protocol === "http:" && parsed.hostname === "127.0.0.1"))
      );
    }),
  ),
});

export type Receiver = typeof Webhook.Type;

/** The local policy selects fixed sources and one exact, credential-free loopback model. */
export const LocalPolicy = Schema.Struct({
  ...Rules.fields,
  host: Host,
  webhook: Schema.optionalKey(Webhook),
  sources: Schema.Array(Source).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
});

type LocalPolicy = typeof LocalPolicy.Type;

const Consent = Schema.Struct({
  account: binding,
  fingerprint: binding,
  key: binding,
  policy: LocalPolicy,
  hashes: Schema.Array(binding).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  paused: Schema.Boolean,
});

export type Consent = typeof Consent.Type;

const strict = { onExcessProperty: "error" } as const;
const parsePolicy = Schema.decodeSync(Schema.fromJsonString(LocalPolicy), strict);
const parseConsent = Schema.decodeSync(Schema.fromJsonString(Consent), strict);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const file = (profile: Selection) => join(profile.directory, "wake.json");

export function accountId(profile: Selection, origin: string, clientId: string) {
  return digest(JSON.stringify([profile.name, origin, clientId]));
}

const changed = () =>
  new ClientFailure({
    code: "Integrity",
    message:
      "The approved policy, account or source changed. Pause wake and approve a fresh policy.",
  });

function fingerprint(account: string, policy: LocalPolicy, hashes: readonly string[]) {
  return digest(JSON.stringify([account, policy, hashes]));
}

/** Read a bounded regular file through a verified handle. Do not follow links or open devices. */
async function text(path: string, bytes: number) {
  if (!Schema.is(absolute)(path)) throw changed();
  const before = await lstat(path);

  if (
    !before.isFile() ||
    before.nlink !== 1 ||
    before.size < 1 ||
    before.size > bytes ||
    normalize(await realpath(path)) !== normalize(path)
  )
    throw changed();
  const readOnly = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(path, readOnly);

  try {
    const info = await handle.stat();

    if (
      !info.isFile() ||
      info.dev !== before.dev ||
      info.ino !== before.ino ||
      info.nlink !== 1 ||
      info.size !== before.size
    )
      throw changed();
    const data = new Uint8Array(bytes + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);

    if (bytesRead !== info.size) throw changed();
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead));

    if (!contents.trim() || contents.includes("\0")) throw changed();

    return contents;
  } finally {
    await handle.close();
  }
}

async function readSources(policy: LocalPolicy) {
  const result = [];

  for (const { title, path } of policy.sources) {
    if (
      !/\.(md|txt)$/i.test(path) ||
      /(^|[\\/])\.(sidebar|ssh|gnupg|aws|config|codex|claude|t3|git)([\\/]|$)/i.test(path)
    )
      throw changed();
    const content = await text(path, 8192);
    result.push({ title, content, hash: digest(content) });
  }

  return result;
}

export type SourceText = Pick<Awaited<ReturnType<typeof readSources>>[number], "title" | "content">;

export async function sources(consent: Consent) {
  const entries = await readSources(consent.policy);

  if (
    entries.length !== consent.hashes.length ||
    entries.some((entry, i) => entry.hash !== consent.hashes[i])
  )
    throw changed();

  return entries.map(({ title, content }) => ({ title, content }));
}

export async function propose(profile: Selection, path: string) {
  const grant = await readGrant(profile.file);
  const account = accountId(profile, grant.origin, grant.clientId);
  const policy = parsePolicy(await text(path, 32768));

  if (
    policy.webhook &&
    (policy.webhook.port === policy.host.port ||
      (policy.webhook.url.startsWith("http:") && !grant.origin.startsWith("http://127.0.0.1:")))
  )
    throw changed();
  const hashes = (await readSources(policy)).map(({ hash }) => hash);

  return Consent.make({
    account,
    key: randomBytes(32).toString("hex"),
    policy,
    hashes,
    paused: false,
    fingerprint: fingerprint(account, policy, hashes),
  });
}

export function summary(consent: Consent): PolicySummary {
  const { host, sources, webhook, ...policy } = consent.policy;

  return {
    ...policy,
    engine: host.adapter === "t3" ? "t3" : "acp",
    ...(webhook ? { callback: true } : undefined),
    sources: sources.length,
    fingerprint: consent.fingerprint,
  };
}

export async function readConsent(profile: Selection) {
  const data = await readFile(file(profile), "utf8").catch((error) => {
    if (missing(error)) return;
    throw changed();
  });

  if (data === undefined) return;
  const record = parseConsent(data);

  if (record.fingerprint !== fingerprint(record.account, record.policy, record.hashes))
    throw changed();

  return record;
}

export async function installedConsent(profile: Selection) {
  const current = await readConsent(profile);

  if (!current) throw invalid("Wake is off. Propose a local policy first.");

  return current;
}

export async function assertCurrent(profile: Selection, consent: Consent) {
  const current = await installedConsent(profile);

  if (current.paused || current.key !== consent.key || current.fingerprint !== consent.fingerprint)
    throw changed();

  const grant = await readGrant(profile.file);

  if (accountId(profile, grant.origin, grant.clientId) !== consent.account) throw changed();
}

export const saveConsent = (profile: Selection, record: Consent) =>
  writePrivate(file(profile), JSON.stringify(record));

export const forgetConsent = (profile: Selection) => rm(file(profile), { force: true });

/** One OS-released lock for each daemon and a separate short-lived lock for local edits. */
export async function locked<A>(
  profile: Selection,
  kind: "daemon" | "policy",
  body: () => Promise<A>,
) {
  const { Database } = await import("bun:sqlite");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(profile.directory, { recursive: true, mode: 0o700 });
  const lock = new Database(join(profile.directory, kind + ".lock"));

  try {
    try {
      lock.run("BEGIN IMMEDIATE");
    } catch {
      throw new ClientFailure({
        code: "Conflict",
        message: "Another process is managing this profile.",
      });
    }

    return await body();
  } finally {
    lock.close();
  }
}
