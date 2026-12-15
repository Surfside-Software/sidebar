import { strict as assert } from "node:assert";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const bin = resolve("dist", process.platform === "win32" ? "sidebar.exe" : "sidebar");
const home = await mkdtemp(join(tmpdir(), "sidebar-bench-"));

try {
  const durations: number[] = [];

  for (let i = 0; i < 30; i++) {
    const start = performance.now();

    const result = Bun.spawnSync([bin, "hook", "--profile", "offline"], {
      cwd: home,
      env: { HOME: home, USERPROFILE: home, PATH: "", SystemRoot: process.env.SystemRoot },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    durations.push(Math.round(performance.now() - start));
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.byteLength + result.stderr.byteLength, 0);
  }

  durations.sort((a, b) => a - b);
  console.log({
    platform: process.platform,
    arch: process.arch,
    bytes: (await stat(bin)).size,
    runs: durations.length,
    hookMedianMs: durations[14],
    hookP95Ms: durations[28],
  });
} finally {
  await rm(home, { recursive: true, force: true });
}
