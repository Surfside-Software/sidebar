import { expect } from "@playwright/test";
import { Schema } from "effect";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Snapshot } from "../../src/agents.ts";
import { binary, listen, type Actor, type InstallationFixture } from "./installation.ts";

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
  pilot: Pick<InstallationFixture, "home" | "env" | "origin">,
  actor: Actor,
  address: string,
  port: number,
  adapter = "local",
  image?: string,
  seconds = 30,
  webhook?: { url: string; port: number },
) {
  const file = join(pilot.home, actor.profile + "-policy.json");
  const source = join(pilot.home, actor.profile + "-log.md");

  const policy = {
    webhook,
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

/** An operator's reverse proxy. Replay authenticated deliveries without retaining event bodies. */
export async function relay() {
  const hold = createServer((_, response) => response.writeHead(503).end());
  const port = await listen(hold);
  const dest = "http://127.0.0.1:" + port + "/incoming";
  let accepted = 0;
  let refused = 0;

  const reverse = createServer(async (request, response) => {
    try {
      const data: Buffer[] = [];

      for await (const chunk of request) data.push(chunk);
      const body = Buffer.concat(data).toString();

      const headers = {
        "content-type": "application/json",
        "x-mcp-subscription-id": String(request.headers["x-mcp-subscription-id"]),
        "webhook-id": String(request.headers["webhook-id"]),
        "webhook-signature": String(request.headers["webhook-signature"]),
        "webhook-timestamp": String(request.headers["webhook-timestamp"]),
      };

      const send = (payload: string) =>
        fetch(dest, { method: "POST", headers, body: payload, redirect: "error" });

      if (body.includes('"eventId"')) {
        if ((await send(body + " ")).status === 400) refused++;

        if ((await send(body)).status === 204) accepted++;
      }

      const result = await send(body);

      if (result.status === 204) accepted++;
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(await result.text());
    } catch {
      response.writeHead(503).end();
    }
  });

  const url = "http://127.0.0.1:" + (await listen(reverse)) + "/incoming";

  return {
    config: { url, port },
    refused: () => refused,
    accepted: () => accepted,
    release: () => hold.close(),
    close() {
      reverse.closeAllConnections();
      reverse.close();

      if (hold.listening) hold.close();
    },
  };
}
