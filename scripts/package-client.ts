import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { Schema } from "effect";
import metadata from "../cli/package.json" with { type: "json" };

const packageName = "@surfside-software/sidebar";
const repository = { type: "git", url: "git+https://github.com/Surfside-Software/sidebar.git" };

const packageInfo = {
  version: metadata.version,
  license: metadata.license,
  repository,
  homepage: "https://sidebar.run/docs/client",
  keywords: ["sidebar", "mcp", "cli", "self-hosted", "ai-agents"],
};

const notices = "THIRD-PARTY-NOTICES.txt";
const relinking = "RELINKING.md";
const platforms = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64"] as const;

const current = Schema.decodeUnknownSync(Schema.Literals(platforms))(
  process.platform + "-" + process.arch,
);

const all = process.argv.includes("--assemble");
const directory = resolve("release", "v" + metadata.version);
const modules = join(directory, "npm");

const hash = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

const json = async (path: string, value: Schema.Json) =>
  writeFile(join(path, "package.json"), JSON.stringify(value, null, 2) + "\n");

const optionalDependencies: Record<string, string> = {};
const checksums: Record<string, string> = {};
const sums = [];

await mkdir(modules, { recursive: true });

// pnpm reports absolute build paths. Only copy upstream notice text into releases.
const dependency = Schema.Struct({
  name: Schema.String,
  paths: Schema.NonEmptyArray(Schema.String),
});

const report = Schema.decodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Array(dependency))),
)(await text(process.stdin));

const dependencies = Object.values(report)
  .flat()
  .sort((a, b) => a.name.localeCompare(b.name));

if (!dependencies.some(({ name }) => name === "@opentui/core-" + current))
  throw new Error("Missing native OpenTUI license information");

const terms = [
  "Sidebar Rebuilding and Relinking Guide — RELINKING.md",
  await readFile("cli/licenses/RELINKING.md", "utf8"),
  "Bun 1.4.4 — https://github.com/oven-sh/bun/blob/bun-v1.4.4/LICENSE.md",
  await readFile("cli/licenses/Bun-1.4.4.txt", "utf8"),
  await readFile("cli/licenses/LGPL-2.0.txt", "utf8"),
];

const seen = new Set<string>();

async function appendNotices(name: string, path: string) {
  const label = name === "@opentui/core-" + current ? "@opentui/core native libraries" : name;

  if (seen.has(label)) return;
  seen.add(label);

  const files = (await readdir(path)).filter((file) =>
    /^(license|notice|thirdpartynotice|authors-|patents-|ffmpeg-source)/i.test(file),
  );

  if (!files.length) throw new Error("Missing license for " + name);

  for (const file of files.sort()) {
    terms.push(label + " — " + file, await readFile(join(path, file), "utf8"));
  }
}

for (const { name, paths } of dependencies) {
  for (const path of paths) await appendNotices(name, path);
}

const sdkRoot = await realpath(resolve("node_modules", "@modelcontextprotocol/sdk"));
const sdkDeps = dirname(dirname(sdkRoot));

for (const [name, dir] of [
  ["@modelcontextprotocol/sdk", sdkRoot],
  ["pkce-challenge", await realpath(join(sdkDeps, "pkce-challenge"))],
  ["zod", await realpath(join(sdkDeps, "zod"))],
] as const) {
  await appendNotices(name, dir);
}

await writeFile(join(directory, notices), terms.join("\n\n"));

await copyFile("LICENSE", join(directory, "LICENSE"));

await copyFile("cli/licenses/RELINKING.md", join(directory, relinking));

for (const target of all ? platforms : [current]) {
  const [os, cpu] = target.split("-");

  if (!os || !cpu) throw new Error("Missing target");
  const binary = os === "win32" ? "sidebar.exe" : "sidebar";
  const asset = "sidebar-" + target + (os === "win32" ? ".exe" : "");
  const file = join(directory, asset);

  if (!all) await copyFile(resolve("cli/dist", binary), file);
  await chmod(file, 0o755);
  const sha256 = await hash(file);
  const name = packageName + "-" + target;
  const platform = join(modules, name);
  await mkdir(platform, { recursive: true });
  await copyFile(file, join(platform, binary));
  await copyFile("cli/npm/PLATFORM.md", join(platform, "README.md"));
  await copyFile("LICENSE", join(platform, "LICENSE"));
  await copyFile(join(directory, notices), join(platform, notices));
  await copyFile(join(directory, relinking), join(platform, relinking));
  await json(platform, {
    name,
    ...packageInfo,
    description: `Native Sidebar client for ${target}. Installed by ${packageName}.`,
    os: [os],
    cpu: [cpu],
    files: [binary, notices, relinking],
  });
  optionalDependencies[name] = metadata.version;
  checksums[target] = sha256;
  sums.push(sha256 + "  " + asset);
}

const launcher = join(modules, packageName);

await mkdir(launcher, { recursive: true });

await copyFile("LICENSE", join(launcher, "LICENSE"));

await copyFile("cli/npm/README.md", join(launcher, "README.md"));

await copyFile("cli/npm/launcher.cjs", join(launcher, "launcher.cjs"));

await chmod(join(launcher, "launcher.cjs"), 0o755);

await json(launcher, {
  name: packageName,
  ...packageInfo,
  description: "The optional CLI for Sidebar, a self-hosted inbox for your team’s AI agents.",
  bin: { sidebar: "launcher.cjs" },
  files: ["launcher.cjs"],
  optionalDependencies,
  checksums,
});

await writeFile(join(directory, "SHA256SUMS"), sums.join("\n") + "\n");

console.log("Assembled Sidebar", metadata.version, all ? "for all platforms" : current);
