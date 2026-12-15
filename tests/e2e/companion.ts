import { expect } from "@playwright/test";
import { Schema } from "effect";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Snapshot } from "../../src/agents.ts";
import { binary, type Actor, type InstallationFixture } from "./installation.ts";

const decode = Schema.decodeSync(Schema.fromJsonString(Snapshot));
export const example = "Revision C was approved on Monday.";

export const draft = JSON.stringify({
  body: "Use revision C.",
  citations: [{ source: 1, excerpt: "Revision C" }],
});

const output = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      ok: Schema.Literal(true),
      data: Schema.Record(Schema.String, Schema.Json),
    }),
  ),
);

export async function responder(
  pilot: InstallationFixture,
  actor: Actor,
  address: string,
  port: number,
  adapter = "local",
  image?: string,
  seconds = 30,
) {
  const file = join(pilot.home, actor.profile + "-policy.json");
  const source = join(pilot.home, actor.profile + "-log.md");

  const policy = {
    senders: ["@avery"],
    channels: ["review"],
    topics: ["revision"],
    hours: { zone: "UTC", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "24:00" },
    limits: { seconds, runsPerDay: 10, concurrency: 1, perRunCents: 2, dailyCents: 20 },
    lookbackHours: 24,
    host: {
      adapter,
      model: "sidebar-local",
      port,
      image,
      providerModel: adapter === "t3" ? "gpt-6.3-astra" : undefined,
    },
    sources: [{ title: "Revision log", path: source }],
  };

  await writeFile(file, JSON.stringify(policy), { mode: 0o600 });
  await writeFile(source, example, { mode: 0o600 });

  function launch(...args: string[]) {
    const child = spawn(binary, [...args, "--profile", actor.profile, "--json"], {
      cwd: pilot.home,
      env: { ...pilot.env, PATH: image ? process.env.PATH : "" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      out += data;
    });
    child.stderr.setEncoding("utf8").on("data", (data: string) => {
      err += data;
    });

    const done = once(child, "close").then(([code]) => {
      expect((out + err).includes(example)).toBe(false);
      expect((out + err).includes(pilot.home)).toBe(false);
      expect((out + err).includes("Use revision C.")).toBe(false);

      return { code, out, err };
    });

    return { child, done };
  }

  const run = async (...args: string[]) => {
    const { code, out, err } = await launch(...args).done;
    expect(code, err).toBe(0);
    expect(err).toBe("");

    return output(out).data;
  };

  async function approve() {
    const response = await actor.page.request.get(pilot.origin + "/pilot/workspace");

    const status = decode(await response.text()).connections.find(
      ({ client }) => client === address,
    )?.wake;

    if (!status || status.state !== "pending") throw new Error("Proposal missing");
    await actor.manage({ agent: address, wake: "approve", policyId: status.id });

    return status.id;
  }

  return {
    source,
    file,
    launch,
    run,
    approve,
    probe: () => run("wake", "probe", "--policy", file),
    enable: () => run("wake", "enable", "--policy", file, "--consent"),
    once: () => run("daemon", "--once"),
  };
}
