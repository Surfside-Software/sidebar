import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const binary = resolve("dist", process.platform === "win32" ? "sidebar.exe" : "sidebar");

async function isolated(
  run: (home: string, launch: (...args: string[]) => ReturnType<typeof invoke>) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), "sidebar test "));

  try {
    await writeFile(join(home, ".env"), "HOME=/invalid\nBUN_OPTIONS=--help\n");
    await writeFile(join(home, "bunfig.toml"), "invalid toml]");
    await run(home, (...args) => invoke(home, args));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function invoke(home: string, args: string[]) {
  const { stdout, stderr, exitCode } = Bun.spawnSync([binary, ...args], {
    cwd: home,
    env: { HOME: home, USERPROFILE: home, PATH: "", SystemRoot: process.env.SystemRoot },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  return { code: exitCode, out: stdout.toString(), err: stderr.toString() };
}

test("compiled discovery works without a runtime, terminal, project or default server", () =>
  isolated(async (_, run) => {
    const result = run("schema", "--json");
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    expect(result.out).toContain('"sidebar_feedback"');
    expect(result.out).toContain('"sidebar_triage"');
    expect(result.out).not.toContain("staging.");
    expect(run("profiles", "--json")).toEqual({ code: 0, out: '{"ok":true,"data":[]}\n', err: "" });
    expect(run("hook", "--profile", "missing")).toEqual({ code: 0, out: "", err: "" });
    expect(run("tui", "--json").code).toBe(1);
    const idle = run("daemon", "--once", "--json");
    expect(idle.code).toBe(0);
    expect(idle.err).toBe("");
    expect(idle.out).toContain('"reason":"Disabled"');
  }));

test("usage failures are a single safe JSON error on stderr", () =>
  isolated(async (_, run) => {
    for (const args of [
      ["setup"],
      ["setup", "--server", "http://example.invalid"],
      ["profiles", "--profile", "../other"],
      ["unknown"],
    ]) {
      const result = run(...args, "--json");
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toMatch(/^\{"ok":false,.*"InvalidInput".+\}\n$/);
    }
  }));

test("read previous portable grants in place, refuse missing origins and profile replacement", () =>
  isolated(async (home, run) => {
    const grants = join(home, ".sidebar", "grants");
    await mkdir(grants, { recursive: true });

    const prior = {
      clientId: "local",
      expires: 0,
      tokens: { access_token: "private-marker", refresh_token: "private-marker", expires_in: 60 },
    };

    await writeFile(join(grants, "old.json"), JSON.stringify(prior));
    await writeFile(
      join(grants, "local.json"),
      JSON.stringify({ ...prior, origin: "https://one.invalid" }),
    );
    const list = run("profiles", "--json");
    expect(list.out).toContain('"name":"old","server":null');
    expect(list.out).toContain("https://one.invalid");
    expect(list.out).not.toContain("private-marker");
    expect(run("status", "--profile", "old", "--json").err).toContain("NotConnected");
    expect(
      run("setup", "--profile", "local", "--server", "https://two.invalid", "--json").err,
    ).toContain("Conflict");
  }));
