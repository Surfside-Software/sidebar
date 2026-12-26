import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import metadata from "../cli/package.json" with { type: "json" };

const run = promisify(execFile);
const { version } = metadata;
const modules = resolve("release", "v" + version, "npm");
const directory = await mkdtemp(join(tmpdir(), "sidebar pack "));
const packageName = "@surfside-software/sidebar";
const native = packageName + "-" + process.platform + "-" + process.arch;
const packages = new Map<string, Uint8Array>();

// Serve only these freshly packed tarballs to the package runners. No publishing or registry credentials.
const registry = createServer((request, response) => {
  // Package managers send the scope separator as either a slash or %2f.
  const body = packages.get((request.url ?? "").replace(/%2f/gi, "/"));

  if (request.method !== "GET" || !body) return response.writeHead(404).end();
  response.writeHead(200, {
    "content-type": request.url?.endsWith(".tgz") ? "application/octet-stream" : "application/json",
    "content-length": body.byteLength,
  });
  response.end(body);
});

registry.listen(0, "127.0.0.1");

await once(registry, "listening");

try {
  const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    registry.address(),
  );

  const base = "http://127.0.0.1:" + port;

  const bun = await run("bun", ["--print", "process.execPath"]);

  const env = {
    PATH: dirname(bun.stdout.trim()) + ":" + process.env.PATH,
    HOME: directory,
    USERPROFILE: directory,
    npm_config_registry: base,
    pnpm_config_registry: base,
    npm_config_cache: join(directory, "npm-cache"),
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    XDG_CACHE_HOME: join(directory, "cache"),
    BUN_INSTALL_CACHE_DIR: join(directory, "bun-cache"),
    BUN_CONFIG_REGISTRY: base,
    TMPDIR: directory,
  };

  const options = { cwd: directory, env, timeout: 90000 };

  for (const name of [native, packageName]) {
    const root = join(modules, name);

    const pkg = Schema.decodeSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))(
      await readFile(join(root, "package.json"), "utf8"),
    );

    assert.equal(pkg.name, name);
    assert.equal(pkg.license, "MIT");
    assert.equal(pkg.homepage, "https://sidebar.run/docs/client");
    assert.match(Schema.decodeUnknownSync(Schema.String)(pkg.description), /Sidebar/);
    assert.deepEqual(pkg.repository, {
      type: "git",
      url: "git+https://github.com/Surfside-Software/sidebar.git",
    });
    const packed = await run("npm", ["pack", root, "--ignore-scripts", "--silent"], options);
    const tarball = "/" + name + "/-/" + basename(name) + "-" + version + ".tgz";
    const bytes = await readFile(join(directory, packed.stdout.trim()));
    const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    const manifest = { ...pkg, dist: { tarball: base + tarball, integrity } };
    packages.set(tarball, bytes);
    packages.set(
      "/" + name,
      new TextEncoder().encode(
        JSON.stringify({
          name,
          "dist-tags": { latest: version },
          versions: { [version]: manifest },
          time: { [version]: "2026-01-01T00:00:00Z" },
        }),
      ),
    );
  }

  for (const [program, ...args] of [["npx", "--yes"], ["bunx"], ["pnpm", "dlx"]]) {
    if (!program) throw new Error("Runner required");

    const result = await run(
      program,
      [...args, packageName + "@" + version, "install", "--json"],
      options,
    );

    assert.match(result.stdout, /"ok":true/);
    const installed = join(directory, ".sidebar", "bin", "sidebar");

    const probe = await run(installed, ["--version"], {
      ...options,
      env: { HOME: directory, PATH: "" },
    });

    assert.equal(probe.stdout.trim(), version);
    console.log(program, "installed verified native client");
    await rm(join(directory, ".sidebar"), { recursive: true });
  }

  await run("npm", ["install", "--ignore-scripts", packageName + "@" + version], options);

  for (const name of [packageName, native]) {
    const readme = await readFile(join(directory, "node_modules", name, "README.md"), "utf8");
    assert.ok(readme.includes("npx @surfside-software/sidebar install"));
    assert.ok(readme.includes("https://sidebar.run/docs/client"));
    assert.equal(
      await readFile(join(directory, "node_modules", name, "LICENSE"), "utf8"),
      await readFile("LICENSE", "utf8"),
    );
  }

  assert.equal(
    await readFile(join(directory, "node_modules", native, "RELINKING.md"), "utf8"),
    await readFile("cli/licenses/RELINKING.md", "utf8"),
  );

  const notices = await readFile(
    join(directory, "node_modules", native, "THIRD-PARTY-NOTICES.txt"),
    "utf8",
  );

  assert.ok(notices.split(/\r?\n/).includes("## Pinned inputs for Sidebar " + version));
  assert.match(notices, /JavaScriptCore/);
  assert.match(notices, /d6375c72affe0f70222cdcb45012b10f0bf3a9d5/);
  assert.match(notices, /05f0fafaa3be31e31d7b4b5c17dc60f62c991171/);
  assert.match(notices, /LICENSE-FFMPEG/);
  assert.match(notices, /8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e/);
  assert.match(notices, /@modelcontextprotocol\/sdk/);
  assert.match(notices, /pkce-challenge/);
  assert.match(notices, /zod — LICENSE/);
  assert.ok(!notices.includes(process.cwd()));

  // Confirm every npm package actually bundled into the CLI has a notice entry.
  // OpenTUI imports every native variant. Only this platform's glibc package is installed.
  const external = [
    "darwin-x64",
    "darwin-arm64",
    "linux-x64",
    "linux-arm64",
    "linux-x64-musl",
    "linux-arm64-musl",
    "win32-x64",
    "win32-arm64",
  ].flatMap((target) =>
    target === process.platform + "-" + process.arch ? [] : ["@opentui/core-" + target],
  );

  const bundleAudit = await run(
    "bun",
    [
      "-e",
      [
        'const res = await Bun.build({ entrypoints: ["cli/src/cli.ts"], target: "bun", metafile: true,',
        "  external: " + JSON.stringify(external) + ",",
        '  define: { "process.env.OPENTUI_LIBC": JSON.stringify("glibc") } });',
        'if (!res.success) throw new AggregateError(res.logs, "CLI bundle failed");',
        "console.log(JSON.stringify(Object.keys(res.metafile.inputs)));",
      ].join(" "),
    ],
    { cwd: process.cwd(), env, timeout: 60000 },
  );

  const inputs = Schema.decodeSync(Schema.fromJsonString(Schema.NonEmptyArray(Schema.String)))(
    bundleAudit.stdout.trim(),
  );

  const bundled = new Set<string>();

  for (const input of inputs) {
    // The last node_modules segment identifies the package in both flat and nested installs.
    const name = input
      .replaceAll("\\", "/")
      .match(/(?:.*\/|^)node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];

    if (name) bundled.add(name);
  }

  assert.ok(bundled.has("effect"), "Expected the CLI bundle to include effect");

  for (const pkg of bundled) {
    const expected = pkg.startsWith("@opentui/core-") ? "@opentui/core native libraries" : pkg;
    assert.ok(notices.includes(expected + " — "), "Missing notice for bundled package " + pkg);
  }

  const bin = join(directory, "node_modules", native, "sidebar");
  await chmod(bin, 0o700);
  await writeFile(bin, "#!/bin/sh\nexit 0\n");
  await assert.rejects(
    run(
      process.execPath,
      [join(directory, "node_modules", packageName, "launcher.cjs"), "--version"],
      options,
    ),
    /verified platform package/,
  );
  console.log("Launcher refused a changed binary");
} finally {
  registry.close();
  registry.closeAllConnections();
  await rm(directory, { recursive: true, force: true });
}
