import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import packageJson from "../package.json" with { type: "json" };
import { ClientFailure } from "../src/failure.ts";
import { select } from "../src/profiles.ts";
import { serviceDefinition } from "../src/service.ts";

const binary = resolve("dist", process.platform === "win32" ? "sidebar.exe" : "sidebar");

async function temporary(
  run: (home: string, launch: (...args: string[]) => ReturnType<typeof invoke>) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), "client app "));

  try {
    await run(home, (...args) => invoke(home, args));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function invoke(home: string, args: string[]) {
  const result = Bun.spawnSync([binary, ...args], {
    cwd: home,
    env: { HOME: home, USERPROFILE: home, PATH: home, SystemRoot: process.env.SystemRoot },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

test(
  "updates are pinned, refuse tampering, and leave the prior binary usable",
  () =>
    temporary(async (home, run) => {
      const bin = join(home, ".sidebar", "bin", basename(binary));
      expect(run("install", "--json").out).toContain('"changed":true');
      expect(run("install", "--json").out).toContain('"changed":false');

      const digest = createHash("sha256")
        .update(await readFile(binary))
        .digest("hex");

      const upgrade = [
        "update",
        "--release",
        packageJson.version,
        "--from",
        binary,
        "--json",
        "--sha256",
      ];

      expect(run(...upgrade, "0".repeat(64)).err).toContain("Integrity");
      expect(run(...upgrade, digest).out).toContain('"changed":false');
      expect(Bun.spawnSync([bin, "--version"]).stdout.toString().trim()).toBe(packageJson.version);
      expect(run("uninstall", "--json").err).toContain("InvalidInput");
      expect(run("uninstall", "--all").code).toBe(0);
      expect(existsSync(bin)).toBe(false);
      await writeFile(bin, "unmanaged");
      expect(run("install", "--json").err).toContain("Conflict");
      expect(run("uninstall", "--all", "--json").err).toContain("Conflict");
      expect(await readFile(bin, "utf8")).toBe("unmanaged");
    }),
  30000,
);

test.skipIf(process.platform === "win32")(
  "serve uses a pinned server image between server releases and honors --image",
  () =>
    temporary(async (home, run) => {
      const config = join(home, "server.env");
      await writeFile(
        config,
        [
          "SIDEBAR_ORIGIN=http://127.0.0.1:8787",
          "SIDEBAR_SECRET=" + crypto.randomUUID(),
          "SIDEBAR_OWNER=owner@example.invalid",
          "SIDEBAR_HANDLE=owner",
          "SIDEBAR_FROM=login@example.invalid",
          "SIDEBAR_MAIL_URL=http://127.0.0.1:8080/mail",
          "SIDEBAR_MAIL_TOKEN=synthetic",
        ].join("\n"),
        { mode: 0o600 },
      );
      await writeFile(join(home, "docker"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/args"\n', {
        mode: 0o700,
      });

      const image = async (...args: string[]) => {
        expect(run("serve", "--config", config, ...args).code).toBe(0);
        const command = (await readFile(join(home, "args"), "utf8")).trim().split("\n");
        expect(command).toContain("--pull=never");

        return command.at(-1);
      };

      expect(await image()).toMatch(/^ghcr\.io\/surfside-software\/sidebar@sha256:[a-f0-9]{64}$/);
      expect(await image("--image", "sidebar:local")).toBe("sidebar:local");
    }),
);

test("login definitions are profile-specific and contain no model or OAuth settings", () => {
  const profile = select(
    { root: "/a&b", bin: "/a&b/$tool %/sidebar", home: "/a&b", grants: "/a&b/grants" },
    "lab",
  );

  if (profile instanceof ClientFailure) throw profile;

  for (const platform of ["linux", "darwin", "win32"] as const) {
    const value = serviceDefinition(profile, platform, 1000, "S-1-5-21-1-2-3-1000");

    if (value instanceof ClientFailure) throw value;

    if (platform === "win32")
      expect(value.contents.match(/<UserId>S-1-5-21-1-2-3-1000<\/UserId>/g)).toHaveLength(2);
    expect(value.contents).toContain("daemon");
    expect(value.contents).toContain("--profile");
    expect(value.contents).toContain("lab");
    expect(value.contents).not.toContain("grants");
    expect(value.contents).toContain(platform === "linux" ? "$$tool %%" : "a&amp;b");
  }
});

test.skipIf(process.platform !== "linux")(
  "explicit consent affects only work sessions and service setup is reversible",
  () =>
    temporary(async (home, run) => {
      const grants = join(home, ".sidebar", "grants");
      await mkdir(grants, { recursive: true });
      const grant = join(grants, "work.json");
      await writeFile(
        grant,
        JSON.stringify({
          origin: "http://127.0.0.1:1",
          clientId: "local",
          expires: 0,
          tokens: { access_token: "synthetic", refresh_token: "synthetic", expires_in: 60 },
        }),
      );

      for (const host of ["claude", "codex"]) {
        await writeFile(join(home, host), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
      }

      const manager = [
        "#!/bin/sh",
        'echo "$@" >> "$HOME/actions"',
        'if [ "$2" = is-enabled ]; then test -f "$HOME/registered"; exit $?; fi',
        'if [ "$2" = enable ]; then : > "$HOME/registered"; fi',
        "",
      ].join("\n");

      await writeFile(join(home, "systemctl"), manager, {
        mode: 0o700,
      });
      const command = join(home, ".sidebar", "bin", "sidebar");
      const args = ["mcp", "--profile", "work"];

      const expectWithoutHook = (host: string, ...flags: string[]) => {
        const session = run(host, ...flags);
        expect(session.code).toBe(0);
        expect(session.out).not.toContain("UserPromptSubmit");
        expect(session.out.trim().split("\n")).toEqual(
          host === "codex"
            ? [
                "-c",
                "mcp_servers.sidebar.command=" + JSON.stringify(command),
                "-c",
                "mcp_servers.sidebar.args=" + JSON.stringify(args),
              ]
            : ["--mcp-config", JSON.stringify({ mcpServers: { sidebar: { command, args } } })],
        );
      };

      expectWithoutHook("codex");
      expectWithoutHook("claude");
      expect(run("hooks", "--enable", "codex,claude").code).toBe(0);

      for (const host of ["codex", "claude"]) {
        const session = run(host, "--", "--version");
        expect(session.code).toBe(0);
        expect(session.out).toContain("UserPromptSubmit");
        expect(session.out).toContain(command);
        expect(session.out).toContain("--version");
        expect(session.out).not.toContain("synthetic");
        expectWithoutHook(host, "--no-notices");
      }

      expect(run("service", "install").code).toBe(0);
      expect(run("service", "status", "--json").out).toContain('"registered":true');
      await rm(join(home, "registered"));
      expect(run("service", "status", "--json").out).toContain('"registered":false');
      expect(run("service", "install").code).toBe(0);
      expect(run("service", "status", "--json").out).toContain('"registered":true');
      expect(run("uninstall", "--all").code).toBe(0);
      const calls = await readFile(join(home, "actions"), "utf8");
      expect(calls).toContain("--user enable --now run.sidebar.work.service");
      expect(calls).toContain("--user disable --now run.sidebar.work.service");
      expect(existsSync(grant)).toBe(true);
      expect(run("hooks", "--json").out).toContain('"enabled":[]');
    }),
  30000,
);
