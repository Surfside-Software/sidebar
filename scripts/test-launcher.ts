// Run the npm launcher against the staged platform package on any OS, including Windows.
// Run `pnpm package:client` first. scripts/test-package.ts covers the package runners on POSIX.
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import metadata from "../cli/package.json" with { type: "json" };

const run = promisify(execFile);
const scope = "@surfside-software";
const native = "sidebar-" + process.platform + "-" + process.arch;
const staged = resolve("release", "v" + metadata.version, "npm", scope);
const directory = await mkdtemp(join(tmpdir(), "sidebar launcher "));
const modules = join(directory, "node_modules", scope);

try {
  // The layout a package manager produces: the launcher beside its exact optional dependency.
  for (const name of ["sidebar", native])
    await cp(join(staged, name), join(modules, name), { recursive: true });
  const launcher = join(modules, "sidebar", "launcher.cjs");
  const options = { cwd: directory, timeout: 30000 };
  const { stdout } = await run(process.execPath, [launcher, "--version"], options);
  assert.equal(stdout.trim(), metadata.version);
  console.log("Launcher started the verified", native, "binary");

  const binary = join(modules, native, process.platform === "win32" ? "sidebar.exe" : "sidebar");
  await writeFile(binary, "changed");
  await assert.rejects(
    run(process.execPath, [launcher, "--version"], options),
    /verified platform package/,
  );
  console.log("Launcher refused a changed binary");
} finally {
  await rm(directory, { recursive: true, force: true });
}
