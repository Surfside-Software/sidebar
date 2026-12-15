#!/usr/bin/env node
// Only the launcher needs Node or Bun. Setup installs the verified native executable.
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { dirname, join } = require("node:path");
const { name: packageName, version, checksums } = require("./package.json");

async function main() {
  const platform = process.platform + "-" + process.arch;
  const name = packageName + "-" + platform;
  const path = require.resolve(name + "/package.json");
  const pkg = require(path);

  if (pkg.name !== name || pkg.version !== version || !checksums[platform]) return false;
  const bin = join(dirname(path), process.platform === "win32" ? "sidebar.exe" : "sidebar");
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(bin)) hash.update(chunk);

  if (hash.digest("hex") !== checksums[platform]) return false;
  const child = spawn(bin, process.argv.slice(2), { stdio: "inherit" });

  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => child.kill(signal));

  return new Promise((resolve) => {
    child.once("error", () => resolve(false));
    child.once("exit", (code) => {
      process.exitCode = code ?? 1;
      resolve(true);
    });
  });
}

function failed() {
  console.error(
    "Sidebar requires the matching, verified platform package. Enable optional dependencies or use the standalone binary.",
  );
  process.exitCode = 1;
}

main().then((ok) => {
  if (!ok) failed();
}, failed);
