import { Schema } from "effect";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const stage = process.argv[2];

if (stage !== "staging" && stage !== "production") throw new Error("Choose staging or production.");

const manifest = Schema.Struct({ settings: Schema.Struct({ authentication: Schema.String }) });

const packageFile = Schema.Struct({
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const { settings } = Schema.decodeUnknownSync(Schema.fromJsonString(manifest))(
  readFileSync(".project-kit/manifest.json", "utf8"),
);

const pkg = Schema.decodeUnknownSync(Schema.fromJsonString(packageFile))(
  readFileSync("package.json", "utf8"),
);

const auth = settings.authentication;

if (auth === "undecided" || !["none", "private", "accounts"].includes(auth)) {
  throw new Error(
    "Decide and record authentication in .project-kit/manifest.json before deployment.",
  );
}

if (auth !== "none") {
  if (!pkg.scripts?.["test:auth"])
    throw new Error(
      "Implement authentication and a test:auth script covering rejected and authorized requests before deployment.",
    );
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

  const result = spawnSync(pnpm, ["test:auth"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (result.status !== 0) process.exit(result.status ?? 1);
}

const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
const status = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" });

if (head.status !== 0 || status.status !== 0 || status.stdout.trim())
  throw new Error("Deploy a clean, committed checkout.");

if (stage === "production" && process.env.STAGED_COMMIT !== head.stdout.trim()) {
  throw new Error("Set STAGED_COMMIT to the commit tested on staging before promoting it.");
}

const sync = spawnSync(
  process.execPath,
  [fileURLToPath(new URL("../node_modules/@sveltejs/kit/svelte-kit.js", import.meta.url)), "sync"],
  { stdio: "inherit" },
);

if (sync.status !== 0) process.exit(sync.status ?? 1);

const alchemy = fileURLToPath(new URL("../node_modules/alchemy/bin/cli.js", import.meta.url));

const result = spawnSync(
  process.execPath,
  [alchemy, "deploy", "--stage", stage, "--no-input", "--yes"],
  {
    stdio: "inherit",
  },
);

process.exit(result.status ?? 1);
