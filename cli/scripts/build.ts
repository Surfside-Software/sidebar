// Compile src/cli.ts into one self-contained executable in dist/, then run a
// native build once to prove it starts. Cross-compile with a Bun target:
//   bun scripts/build.ts --target bun-darwin-arm64
import { parseArgs } from "node:util";

const targets = [
  "bun-linux-x64",
  "bun-linux-arm64",
  "bun-linux-x64-musl",
  "bun-linux-arm64-musl",
  "bun-darwin-x64",
  "bun-darwin-arm64",
  "bun-windows-x64",
] as const satisfies ReadonlyArray<Bun.Build.CompileTarget>;

const { values } = parseArgs({ options: { target: { type: "string" } } });
const target = targets.find((candidate) => candidate === values.target);

if (values.target !== undefined && target === undefined) {
  console.error(`Unknown target ${values.target}. Use one of: ${targets.join(", ")}`);
  process.exit(1);
}

const windows = target === undefined ? process.platform === "win32" : target.includes("windows");
const name = target === undefined ? "sidebar" : `sidebar-${target.slice(4)}`;
const outfile = `dist/${name}${windows ? ".exe" : ""}`;

// A shipped binary must not pick up a .env or bunfig.toml from wherever it runs.
const compile = { outfile, autoloadDotenv: false, autoloadBunfig: false };

const result = await Bun.build({
  entrypoints: ["src/cli.ts"],
  define: {
    // Fix libc at build time so the bundler only needs the matching OpenTUI library.
    "process.env.OPENTUI_LIBC": JSON.stringify(target?.includes("musl") ? "musl" : "glibc"),
    "import.meta.env.SIDEBAR_COMPILED": JSON.stringify("native"),
  },
  minify: true,
  compile: target === undefined ? compile : { ...compile, target },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

if (target === undefined) {
  const smoke = Bun.spawnSync([outfile, "--version"], { stdout: "pipe", stderr: "inherit" });

  if (smoke.exitCode !== 0) {
    console.error(`${outfile} --version exited with status ${smoke.exitCode}`);
    process.exit(1);
  }

  console.log(`Built ${outfile} (${smoke.stdout.toString().trim()})`);
} else {
  console.log(`Built ${outfile}`);
}
