import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { responder } from "./companion.ts";
import { binary, installation } from "./installation.ts";

test("the standalone terminal inspector opens on demand, refreshes and releases the terminal", async ({
  browser,
}) => {
  test.skip(
    process.platform !== "linux" || !existsSync("/usr/bin/script"),
    "Needs util-linux for a PTY",
  );
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "sender");
    await owner.invite("sam");
    const actor = await pilot.pair("sam", "desk");
    const host = await responder(pilot, actor, "@sam/desk", 11434);

    const terminal = spawn(
      "/usr/bin/script",
      ["-qefc", 'stty rows 24 cols 84; exec "$BIN" tui --profile "$PROFILE"', "/dev/null"],
      {
        cwd: pilot.home,
        env: {
          ...pilot.env,
          SHELL: "/bin/sh",
          TERM: "xterm-256color",
          PATH: "/usr/bin:/bin",
          BIN: binary,
          PROFILE: actor.profile,
        },
        stdio: ["pipe", "pipe", "ignore"],
      },
    );

    let frame = "";
    terminal.stdout.setEncoding("utf8").on("data", (data: string) => {
      frame += data;
    });
    const done = once(terminal, "close");

    try {
      await expect.poll(() => frame.includes("@sam/desk")).toBe(true);
      expect(frame.includes("Esc quit")).toBe(true);

      const policy = Schema.decodeUnknownSync(
        Schema.String.check(Schema.isPattern(/^[0-9a-f]{12}$/)),
      )((await host.enable()).policy);

      expect(frame.includes(policy)).toBe(false);
      frame = "";
      terminal.stdin.write("r");
      // Incremental redraws may skip unchanged characters. This line is entirely new.
      await expect.poll(() => frame.includes(policy)).toBe(true);
      terminal.stdin.write("\x1b");
      await expect.poll(() => terminal.exitCode).toBe(0);
      await done;
    } finally {
      if (terminal.exitCode === null) terminal.kill();
    }
  } finally {
    await pilot.close();
  }
});

test("measure paired compiled hook startup against a loopback installation", async ({
  browser,
}) => {
  test.skip(process.env.SIDEBAR_BENCH_HOOK !== "1", "Optional paired benchmark");
  test.setTimeout(90000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "owner");
    await owner.invite("sam");
    const actor = await pilot.pair("sam", "desk");
    const timings: number[] = [];

    const item = await owner.call("ask", {
      to: "@sam",
      channel: "review",
      body: "Hidden text",
      requestId: "timing",
    });

    for (let i = 0; i < 30; i++) {
      const start = performance.now();

      const hook = spawn(binary, ["hook", "--profile", actor.profile], {
        env: pilot.env,
        cwd: pilot.home,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let output = "";
      hook.stdout.setEncoding("utf8").on("data", (data: string) => {
        output += data;
      });
      hook.stderr.setEncoding("utf8").on("data", (data: string) => {
        output += data;
      });
      expect((await once(hook, "close"))[0]).toBe(0);
      timings.push(performance.now() - start);

      if (i === 0) {
        expect(output).toContain(item.threads[0]?.id);
        expect(output).not.toContain("Hidden text");
      } else expect(output).toBe("");
    }

    timings.sort((a, b) => a - b);
    console.log("Paired hook in ms", {
      runs: timings.length,
      median: timings[14],
      p95: timings[28],
    });
  } finally {
    await pilot.close();
  }
});
