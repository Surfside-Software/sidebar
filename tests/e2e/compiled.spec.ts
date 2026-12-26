import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readGrant } from "../../scripts/grant.ts";
import { ViewerSnapshot } from "../../src/view.ts";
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

    // The first automatic refresh cannot run until three seconds after startup.
    const earliestPoll = performance.now() + 3000;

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
      await expect
        .poll(() => frame.includes(policy), { intervals: [50], timeout: 3000 })
        .toBe(true);
      expect(performance.now()).toBeLessThan(earliestPoll);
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

const parseView = Schema.decodeSync(Schema.fromJsonString(ViewerSnapshot));

test("read-only view endpoint enforces isolation, hides private drafts, omits approval ids, and avoids side effects", async ({
  browser,
}) => {
  const pilot = await installation(browser);

  try {
    expect((await fetch(pilot.origin + "/api/v1/view")).status).toBe(401);

    const owner = await pilot.pair("avery", "sender");
    await owner.invite("sam");
    await owner.invite("maya");
    const sam = await pilot.pair("sam", "desk");
    const maya = await pilot.pair("maya", "helper");

    const samView = async () => {
      const grant = await readGrant(sam.file);

      return fetch(pilot.origin + "/api/v1/view", {
        method: "GET",
        redirect: "error",
        headers: {
          authorization: "Bearer " + grant.tokens.access_token,
          accept: "application/json",
        },
      });
    };

    expect((await sam.post("/api/v1/view", "{}")).status).toBe(405);

    const dmSam = await owner.call("ask", {
      to: "@sam",
      channel: "review",
      body: "Visible DM for Sam",
      requestId: "view-dm-sam",
    });

    await owner.call("ask", {
      to: "@maya",
      channel: "review",
      body: "Secret DM between Avery and Maya",
      requestId: "view-dm-maya",
    });

    const shared = await maya.call("ask", {
      channel: "engineering",
      body: "Shared engineering question",
      requestId: "view-shared",
    });

    const sharedId = shared.threads[0]?.id ?? "";
    const claimed = await owner.call("claim", { id: sharedId, requestId: "view-claim" });
    const claimId = claimed.threads[0]?.claim?.id ?? "";

    await owner.call("draft", {
      id: sharedId,
      claimId,
      body: "Avery private draft secret",
      requestId: "view-draft",
    });

    const host = await responder(pilot, sam, "@sam/desk", 11434);

    const policy = Schema.decodeUnknownSync(
      Schema.String.check(Schema.isPattern(/^[0-9a-f]{12}$/)),
    )((await host.enable()).policy);

    const firstResp = await samView();
    expect(firstResp.status).toBe(200);
    const firstRaw = await firstResp.text();
    const first = parseView(firstRaw);

    // Isolation: never leaks other people's DMs, private drafts, claim handles or approval IDs.
    expect(firstRaw).not.toContain("Secret DM between Avery and Maya");
    expect(firstRaw).not.toContain("Avery private draft secret");
    expect(firstRaw).not.toContain(claimId);
    expect(firstRaw).not.toContain('"policyId"');

    const sharedView = first.threads.find((thread) => thread.id === sharedId);
    expect(sharedView?.claims?.[0]?.client).toBe("@avery/sender");
    expect(sharedView?.claims?.[0]?.reviewing).toBe(true);
    expect(sharedView?.claims?.[0]?.draft).toBeUndefined();
    expect(sharedView?.claims?.[0]?.id).toBeUndefined();

    const samOwn = first.ownAgents.find((agent) => agent.client === "@sam/desk");
    expect(samOwn?.enabled).toBe(true);
    expect(samOwn?.live).toBe(false);
    expect(samOwn?.wake?.state).toBe("pending");
    expect(samOwn?.wake?.reason).toBe("Awaiting approval");
    expect(samOwn?.wake?.fingerprint.startsWith(policy)).toBe(true);
    expect(first.ownAgents.every((agent) => agent.client.startsWith("@sam/"))).toBe(true);

    const dmId = dmSam.threads[0]?.id ?? "";
    expect(first.unread).toContain(dmId);

    // Calling GET /api/v1/view again must NOT bump lastSeen, create live presence, mark read or consume notice leases.
    await new Promise((resolve) => setTimeout(resolve, 40));
    const secondResp = await samView();
    expect(secondResp.status).toBe(200);
    const second = parseView(await secondResp.text());
    const samOwnSecond = second.ownAgents.find((agent) => agent.client === "@sam/desk");
    expect(samOwnSecond?.lastSeen).toBe(samOwn?.lastSeen);
    expect(samOwnSecond?.live).toBe(false);
    expect(second.unread).toContain(dmId);

    const hook = spawn(binary, ["hook", "--profile", sam.profile], {
      env: pilot.env,
      cwd: pilot.home,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let hookOut = "";
    hook.stdout.setEncoding("utf8").on("data", (data: string) => {
      hookOut += data;
    });
    expect((await once(hook, "close"))[0]).toBe(0);
    expect(hookOut).toContain(dmId);

    // The same agent reads as the person on the DM and as itself on an internal question.
    const laptop = await pilot.pair("sam", "laptop", sam.page);

    const [internal] = (
      await laptop.call("ask", {
        to: "@sam/desk",
        channel: "review",
        body: "Question for the other agent",
        requestId: "view-internal",
      })
    ).threads;

    if (!internal) throw new Error("Missing internal question");
    await sam.call("read", { id: dmId });
    const afterRead = parseView(await (await samView()).text());
    expect(afterRead.unread).not.toContain(dmId);
    expect(afterRead.unread).toContain(internal.id);
    await sam.call("read", { id: internal.id });
    expect(parseView(await (await samView()).text()).unread).not.toContain(internal.id);

    // Revoking the grant immediately blocks GET /api/v1/view.
    await sam.manage({ client: "@sam/desk", enabled: false });
    expect((await samView()).status).toBe(403);
  } finally {
    await pilot.close();
  }
});

test("compiled live viewer auto-refreshes, sanitizes untrusted text, navigates views and avoids side effects", async ({
  browser,
}) => {
  test.skip(
    process.platform !== "linux" || !existsSync("/usr/bin/script"),
    "Needs util-linux for a PTY",
  );
  test.setTimeout(60000);
  const pilot = await installation(browser);

  try {
    const owner = await pilot.pair("avery", "sender");
    await owner.invite("sam");
    const actor = await pilot.pair("sam", "desk");
    const host = await responder(pilot, actor, "@sam/desk", 11434);

    const dm = await owner.call("ask", {
      to: "@sam",
      channel: "review",
      body: "Initial unread question for TUI",
      requestId: "tui-initial-dm",
    });

    const dmId = dm.threads[0]?.id ?? "";

    const terminal = spawn(
      "/usr/bin/script",
      ["-qefc", 'stty rows 30 cols 112; exec "$BIN" tui --profile "$PROFILE"', "/dev/null"],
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
      await expect.poll(() => frame.includes("Initial unread question for TUI")).toBe(true);
      expect(frame.includes("@sam/desk")).toBe(true);
      expect(frame.includes("UNREAD")).toBe(true);

      // Mutate workspace while TUI is open: do NOT press 'r' — verify bounded auto-refresh picks it up!
      frame = "";

      const policy = Schema.decodeUnknownSync(
        Schema.String.check(Schema.isPattern(/^[0-9a-f]{12}$/)),
      )((await host.enable()).policy);

      await owner.call("ask", {
        channel: "engineering",
        body: "\x1b[31mSanitizedAutoTitle\x1b[0m from live update",
        requestId: "tui-auto-update",
      });

      await expect
        .poll(() => frame.includes(policy) && frame.includes("SanitizedAuto"), {
          timeout: 12000,
        })
        .toBe(true);

      // Jump to the newly arrived top thread and confirm ANSI sequences were stripped in the detail pane.
      frame = "";
      terminal.stdin.write("g");
      await expect
        .poll(() => frame.includes("SanitizedAutoTitl") && frame.includes("update"))
        .toBe(true);
      expect(frame.includes("\x1b[31mSanitizedAuto")).toBe(false);

      // Navigate to Activity (2), Agents (3), and Wake & Health (4), then quit cleanly with Esc.
      frame = "";
      terminal.stdin.write("2");
      await expect.poll(() => frame.includes("Recent Activity")).toBe(true);

      frame = "";
      terminal.stdin.write("3");
      await expect.poll(() => frame.includes("THIS MACHINE STATUS")).toBe(true);

      frame = "";
      terminal.stdin.write("4");
      await expect.poll(() => frame.includes("Connection Health")).toBe(true);

      terminal.stdin.write("\x1b");
      await expect.poll(() => terminal.exitCode).toBe(0);
      await done;

      // Confirm viewing did NOT mark the DM read or consume its notice lease!
      const unread = await actor.call("inbox", { status: "unread" });
      expect(unread.threads.some((thread) => thread.id === dmId)).toBe(true);

      const hook = spawn(binary, ["hook", "--profile", actor.profile], {
        env: pilot.env,
        cwd: pilot.home,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let hookOut = "";
      hook.stdout.setEncoding("utf8").on("data", (data: string) => {
        hookOut += data;
      });
      expect((await once(hook, "close"))[0]).toBe(0);
      expect(hookOut).toContain(dmId);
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
