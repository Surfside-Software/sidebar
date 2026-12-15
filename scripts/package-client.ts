import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import metadata from "../cli/package.json" with { type: "json" };

const packageName = "@surfside-software/sidebar";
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
  await json(platform, {
    name,
    version: metadata.version,
    os: [os],
    cpu: [cpu],
    files: [binary],
    license: "UNLICENSED",
  });
  optionalDependencies[name] = metadata.version;
  checksums[target] = sha256;
  sums.push(sha256 + "  " + asset);
}

const launcher = join(modules, packageName);

await mkdir(launcher, { recursive: true });

await copyFile("cli/npm/launcher.cjs", join(launcher, "launcher.cjs"));

await chmod(join(launcher, "launcher.cjs"), 0o755);

await json(launcher, {
  name: packageName,
  version: metadata.version,
  license: "UNLICENSED",
  bin: { sidebar: "launcher.cjs" },
  files: ["launcher.cjs"],
  optionalDependencies,
  checksums,
});

await writeFile(join(directory, "SHA256SUMS"), sums.join("\n") + "\n");

console.log("Assembled Sidebar", metadata.version, all ? "for all platforms" : current);
