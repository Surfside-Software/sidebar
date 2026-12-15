import { Effect, Schema } from "effect";
import { readdir, mkdir, rename, writeFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Profile, profileFile, readGrant } from "../../scripts/grant.ts";
import { ClientFailure, invalid, storage } from "./failure.ts";

export const missing = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }));

/** Installed paths never depend on import.meta.url, a package runner's cache or the current directory. */
export function installationPaths() {
  const home = homedir();

  if (!isAbsolute(home)) return invalid("Sidebar needs an absolute home directory.");
  const root = join(home, ".sidebar");
  const binary = process.platform === "win32" ? "sidebar.exe" : "sidebar";

  return {
    root,
    bin: join(root, "bin", binary),
    grants: join(root, "grants"),
    home,
  };
}

export type InstallationPaths = Exclude<ReturnType<typeof installationPaths>, ClientFailure>;

export function select(paths: InstallationPaths, name: string) {
  if (!Schema.is(Profile)(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))
    return invalid("Use a short profile name with letters, digits, hyphens or underscores.");

  return {
    ...paths,
    name,
    file: profileFile(paths.grants, name),
    directory: join(paths.root, "profiles", name),
  };
}

export type Selection = Exclude<ReturnType<typeof select>, ClientFailure>;

/** Public, local profile metadata. A missing origin never selects a remote default. */
export const describeProfile = (profile: Selection) =>
  Effect.tryPromise({
    try: async () => {
      const { origin } = await readGrant(profile.file);

      return { name: profile.name, server: origin };
    },
    catch: () =>
      new ClientFailure({
        code: "NotConnected",
        message:
          "No usable grant for this profile. Run sidebar setup --server with a fresh profile.",
      }),
  });

export const profiles = (paths: InstallationPaths) =>
  Effect.tryPromise({
    try: async () => {
      const entries = await readdir(paths.grants, { withFileTypes: true });
      const result = [];

      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
        const profile = select(paths, entry.name.slice(0, -5));

        if (profile instanceof ClientFailure) continue;
        const grant = await readGrant(profile.file).catch(() => undefined);
        result.push({ name: profile.name, server: grant?.origin ?? null });
      }

      return result.sort((a, b) => a.name.localeCompare(b.name));
    },
    catch: (error) => (missing(error) ? null : storage()),
  }).pipe(
    Effect.catchIf(
      (error) => error === null,
      () => Effect.succeed([]),
    ),
  );

/** Atomic private replacement for policy, status and installation records. */
export async function writePrivate(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + crypto.randomUUID();

  try {
    await writeFile(temp, content, { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
