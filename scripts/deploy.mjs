import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";

const stage = process.argv[2];

if (stage !== "staging" && stage !== "production")
  throw new Error("Deploy either the staging or the production installation.");

const manifest = JSON.parse(readFileSync(".project-kit/manifest.json", "utf8"));

if (manifest.settings?.authentication !== "accounts")
  throw new Error("Sidebar requires an authenticated workspace.");

const status = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" });

if (status.status !== 0 || status.stdout.trim())
  throw new Error("Deploy a clean, committed checkout.");

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const tests = spawnSync(pnpm, ["test:auth"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (tests.status !== 0) process.exit(tests.status ?? 1);

process.umask(0o077);

const directory = join(homedir(), ".local", "share", "sidebar", stage);

process.env.ALCHEMY_DIR ??= join(directory, "alchemy");

if (!process.env.SIDEBAR_OWNER) process.loadEnvFile(join(directory, "config.env"));

if (
  !process.env.SIDEBAR_OWNER ||
  (process.env.SIDEBAR_SECRET?.length ?? 0) < 32 ||
  (process.env.ALCHEMY_STATE_PASSPHRASE?.length ?? 0) < 32
)
  throw new Error(
    `Configure the owner, signing secret and state passphrase in ${join(directory, "config.env")}.`,
  );

const alchemy = fileURLToPath(new URL("../node_modules/alchemy/bin/cli.js", import.meta.url));

const result = spawnSync(
  process.execPath,
  [alchemy, "deploy", "--stage", stage, "--no-input", "--yes"],
  {
    stdio: "inherit",
  },
);

process.exit(result.status ?? 1);
