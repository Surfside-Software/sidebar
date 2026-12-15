import { createHash, createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import {
  copyFile,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const identity = "installation.sha256";
const lock = "server.lock";
const index = "snapshot.sha256";

function exclusive(directory: string) {
  const database = new DatabaseSync(join(directory, lock));

  try {
    database.exec("BEGIN IMMEDIATE");

    return () => database.close();
  } catch (error) {
    database.close();
    throw error;
  }
}

/** The runtime and offline exporter must never operate on a live volume together. */
export async function openVolume(directory: string, secret: string, origin: string) {
  if (!isAbsolute(directory)) throw new Error("Use an absolute directory");
  await mkdir(directory, { recursive: true, mode: 0o700 });

  if (existsSync(join(directory, index))) throw new Error("Restore the backup before serving");
  const release = exclusive(directory);

  try {
    const path = join(directory, identity);
    const expected = createHmac("sha256", secret).update(origin).digest("hex");

    if (!existsSync(path)) await writeFile(path, expected, { flag: "wx", mode: 0o600 });
    else if ((await readFile(path, "utf8")) !== expected) throw new Error("Configuration mismatch");

    return release;
  } catch (error) {
    release();
    throw error;
  }
}

async function copyTree(
  from: string,
  to: string,
  base: string,
  hash: ReturnType<typeof createHash>,
) {
  for (const entry of (await readdir(from, { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    if (!base && [lock, index].includes(entry.name)) continue;
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    const name = base + "/" + entry.name;

    if (entry.isDirectory()) {
      await mkdir(target, { mode: 0o700 });
      await copyTree(source, target, name, hash);
    } else if (entry.isFile() && (await lstat(source)).nlink === 1) {
      await copyFile(source, target);
      await chmod(target, 0o600);

      const digest = createHash("sha256")
        .update(await readFile(target))
        .digest("hex");

      hash.update(JSON.stringify([name, digest]));
    } else throw new Error("Expected ordinary files and directories");
  }
}

/** Copy a stopped installation to a new private directory, verifying bytes on restore. */
export async function snapshot(action: "backup" | "restore", from: string, to: string) {
  if (!isAbsolute(from) || !isAbsolute(to) || !(await lstat(from)).isDirectory())
    throw new Error("Invalid snapshot directories");
  const diff = relative(await realpath(from), join(await realpath(dirname(to)), basename(to)));

  if (!diff.startsWith(".." + sep) && !isAbsolute(diff)) throw new Error("Nested snapshot");

  if (!(await lstat(join(from, identity))).isFile())
    throw new Error("Missing installation identity");
  const restore = action === "restore";

  if (restore !== existsSync(join(from, index))) throw new Error("Unexpected snapshot type");
  const release = restore ? () => {} : exclusive(from);

  try {
    await mkdir(to, { mode: 0o700 });

    try {
      const hash = createHash("sha256");
      await copyTree(from, to, "", hash);
      const digest = hash.digest("hex");

      if (restore) {
        if ((await readFile(join(from, index), "utf8")) !== digest)
          throw new Error("Snapshot damaged");
      } else await writeFile(join(to, index), digest, { mode: 0o600, flag: "wx" });

      return digest;
    } catch (error) {
      await rm(to, { recursive: true, force: true });
      throw error;
    }
  } finally {
    release();
  }
}
