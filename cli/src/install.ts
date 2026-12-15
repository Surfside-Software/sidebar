import { Effect, Schema } from "effect";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, copyFile, link, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import packageJson from "../package.json" with { type: "json" };
import { ClientFailure, invalid, storage } from "./failure.ts";
import { writePrivate, type InstallationPaths } from "./profiles.ts";

// The OS releases this lock on process exit, including interrupted upgrades.
async function exclusive<A>(paths: InstallationPaths, run: () => Promise<A>) {
  const { Database } = await import("bun:sqlite");
  await mkdir(dirname(paths.bin), { recursive: true, mode: 0o700 });
  const lock = new Database(join(paths.root, "install.lock"));

  try {
    lock.run("BEGIN IMMEDIATE");

    return await run();
  } finally {
    lock.close();
  }
}

const Version = Schema.String.check(
  Schema.isPattern(/^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/),
);

const Digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Receipt = Schema.Struct({ version: Version, sha256: Digest });
const receipt = (paths: InstallationPaths) => join(paths.root, "install.json");

const integrity = () =>
  new ClientFailure({
    code: "Integrity",
    message: "Version or SHA-256 mismatch. The installed client was left in place.",
  });

const conflict = () =>
  new ClientFailure({
    code: "Conflict",
    message: "An unmanaged or modified executable occupies the install location.",
  });

async function digest(path: string) {
  const hash = createHash("sha256");

  for await (const chunk of Bun.file(path).stream()) hash.update(chunk);

  return hash.digest("hex");
}

const order = new Intl.Collator("en", { numeric: true });

async function installed(paths: InstallationPaths) {
  if (!existsSync(paths.bin)) return;

  if (!(await lstat(paths.bin)).isFile()) throw conflict();

  const prior = await readFile(receipt(paths), "utf8")
    .then(Schema.decodeSync(Schema.fromJsonString(Receipt)))
    .catch(() => undefined);

  if (!prior || prior.sha256 !== (await digest(paths.bin))) throw conflict();

  return prior;
}

export type Upgrade = {
  readonly release: string;
  readonly sha256: string;
  readonly from: string;
};

async function stageRelease(upgrade: Upgrade, file: string, signal: AbortSignal) {
  if (upgrade.from) return copyFile(upgrade.from, file);
  const suffix = process.platform === "win32" ? ".exe" : "";
  const asset = "sidebar-" + process.platform + "-" + process.arch + suffix;

  const url =
    "https://github.com/Surfside-Software/sidebar/releases/download/v" +
    upgrade.release +
    "/" +
    asset;

  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
  });

  if (!response.ok || !response.body)
    throw new ClientFailure({
      code: "Unavailable",
      message: "The requested binary is unavailable. Use --from for a private release.",
    });
  const fileSink = Bun.file(file).writer();
  let length = 0;

  try {
    for await (const chunk of response.body) {
      if (!(chunk instanceof Uint8Array)) throw integrity();
      length += chunk.byteLength;

      if (length > 256 * 1024 * 1024) throw integrity();
      await fileSink.write(chunk);
      await fileSink.flush();
    }
  } finally {
    await fileSink.end();
  }
}

/** Only replace a receipt-matched binary, after verifying the exact staged bytes and version. */
export const install = (paths: InstallationPaths, upgrade?: Upgrade) =>
  Effect.tryPromise({
    try: (signal) =>
      exclusive(paths, async () => {
        if (import.meta.env.SIDEBAR_COMPILED !== "native")
          throw invalid("Run the compiled sidebar executable to install it.");

        if (
          upgrade &&
          (!Schema.is(Version)(upgrade.release) ||
            !Schema.is(Digest)(upgrade.sha256) ||
            (upgrade.from && !isAbsolute(upgrade.from)))
        )
          throw invalid(
            "Supply --release X.Y.Z, a trusted --sha256 and optionally --from with an absolute file path.",
          );
        const prior = await installed(paths);

        if (!upgrade && prior) return { version: prior.version, changed: false };

        if (upgrade && !prior) throw invalid("Run sidebar install before updating.");

        if (upgrade && prior && order.compare(upgrade.release, prior.version) < 0)
          throw invalid("Refusing a downgrade. Check the selected version.");
        const version = upgrade?.release ?? packageJson.version;
        const sha256 = upgrade?.sha256 ?? (await digest(process.execPath));

        const temp =
          paths.bin + "." + crypto.randomUUID() + (process.platform === "win32" ? ".exe" : "");

        const backup = temp + ".previous";
        let placed = false;

        try {
          if (upgrade) await stageRelease(upgrade, temp, signal);
          else await copyFile(process.execPath, temp);

          if ((await digest(temp)) !== sha256) throw integrity();
          await chmod(temp, 0o700);

          const probe = Bun.spawnSync([temp, "--version"], {
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
            timeout: 5000,
          });

          if (probe.exitCode !== 0 || probe.stdout.toString().trim() !== version) throw integrity();

          if (prior?.sha256 === sha256) return { version, changed: false };

          if (prior) {
            if (process.platform === "win32") await rename(paths.bin, backup);
            else await link(paths.bin, backup);
          }

          try {
            if (process.platform === "win32" || !prior) await link(temp, paths.bin);
            else await rename(temp, paths.bin);
            placed = true;
            await writePrivate(receipt(paths), JSON.stringify({ version, sha256 }));
          } catch (error) {
            if (prior) {
              if (process.platform === "win32") await rm(paths.bin, { force: true });
              await rename(backup, paths.bin);
            } else if (placed && (await digest(paths.bin)) === sha256) await rm(paths.bin);
            throw error;
          }

          if (prior) await rm(backup, { force: true }).catch(() => undefined);

          return { version, changed: true };
        } finally {
          await rm(temp, { force: true });
        }
      }),
    catch: (error) => (error instanceof ClientFailure ? error : storage()),
  });

/** Keep grants and local policy. Refuse to remove an executable the user replaced. */
export const removeBinary = (paths: InstallationPaths) =>
  Effect.tryPromise({
    try: () =>
      exclusive(paths, async () => {
        if (!(await installed(paths))) return false;

        if (
          process.platform === "win32" &&
          process.execPath.toLowerCase() === paths.bin.toLowerCase()
        ) {
          throw invalid("Run uninstall from a downloaded copy or package runner on Windows.");
        }

        await rm(paths.bin);
        await rm(receipt(paths), { force: true });

        return true;
      }),
    catch: (error) => (error instanceof ClientFailure ? error : storage()),
  });
