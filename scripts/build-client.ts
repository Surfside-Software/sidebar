import { build } from "esbuild";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const dir = "release/sidebar";

await mkdir(dir, { recursive: true });

const result = await build({
  entryPoints: {
    sidebar: "scripts/agent.ts",
    mcp: "scripts/mcp.ts",
    pair: "scripts/pair.ts",
    notice: "scripts/notice.ts",
  },
  format: "esm",
  platform: "node",
  target: "node24",
  bundle: true,
  minify: true,
  metafile: true,
  legalComments: "eof",
  outdir: dir,
  outExtension: { ".js": ".mjs" },
  banner: {
    js: 'import {createRequire as makeRequire} from "node:module";const require=makeRequire(import.meta.url);',
  },
});

const hashes = [];

await copyFile("docs/client.md", dir + "/README.md");

for (const path of [...Object.keys(result.metafile.outputs), dir + "/README.md"]) {
  hashes.push(
    createHash("sha256")
      .update(await readFile(path))
      .digest("hex") +
      "  " +
      path.slice(dir.length + 1),
  );
}

await writeFile(dir + "/SHA256SUMS", hashes.join("\n") + "\n");

console.log("Portable Sidebar client built in", dir);
