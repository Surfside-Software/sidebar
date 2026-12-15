import { expect, test } from "bun:test";
import { Schema } from "effect";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { textOnly } from "../src/responder/completion.ts";
import { pollCadence } from "../src/responder/daemon.ts";
import { privateDraft } from "../src/responder/draft.ts";
import { ClientFailure } from "../src/failure.ts";
import { select } from "../src/profiles.ts";
import {
  assertCurrent,
  LocalPolicy,
  propose,
  readConsent,
  saveConsent,
  sources,
  summary,
  type Host,
} from "../src/responder/policy.ts";

const refused = (result: Promise<object>) =>
  result.then(
    () => false,
    () => true,
  );

const image = "sha256:" + "a".repeat(64);
const model = "local-test";
const port = 17002;
const config = { image, model, port };

test("quiet profiles back off independently, drain pages and return to the server interval on activity", () => {
  const next = pollCadence();
  const delays = Array.from({ length: 5 }, () => next(10000, false, false));
  expect(delays).toEqual([10000, 20000, 30000, 60000, 60000]);
  expect(pollCadence()(10000, false, false)).toBe(10000);
  expect(next(10000, true, true)).toBe(100);
  expect(next(10000, false, false)).toBe(10000);
  expect(next(90000, false, false)).toBe(90000);
  expect(next(10000, false, true)).toBe(10000);
});

test("model frames cannot request execution, permission or human input", () => {
  const cases: [Host, Schema.Json][] = [
    [
      { ...config, adapter: "opencode" },
      { choices: [{ delta: { tool_calls: [{ id: "call" }] } }] },
    ],
    [
      { ...config, adapter: "codex-acp" },
      { type: "response.output_item.added", item: { type: "function_call" } },
    ],
    [
      { ...config, adapter: "codex-acp" },
      { type: "response.completed", response: { output: [{ type: "local_shell_call" }] } },
    ],
    [{ ...config, adapter: "t3" }, { type: "response.function_call_arguments.done" }],
    [
      { ...config, adapter: "claude-agent-acp" },
      { type: "content_block_start", content_block: { type: "tool_use" } },
    ],
    [
      { ...config, adapter: "claude-agent-acp" },
      { type: "content_block_delta", delta: { type: "input_json_delta" } },
    ],
  ];

  for (const [host, value] of cases) {
    expect(() => textOnly(host, "data: " + JSON.stringify(value) + "\n\n")).toThrow();
  }
});

test("model references are exact, scoped, unique quotes with locally chosen titles", () => {
  const documents = [{ title: "Log", content: "The later revision is C." }];
  const reference = { source: 1, excerpt: "revision is C" };

  const proposal = (citations: readonly Schema.Json[]) =>
    privateDraft(JSON.stringify({ body: "C", citations }), documents);

  expect(proposal([reference])).toEqual({
    body: "C",
    source: { title: "Log", excerpt: reference.excerpt },
    additionalSources: [],
  });
  expect(() => proposal([reference, reference])).toThrow();
  expect(() => proposal([{ ...reference, excerpt: "B" }])).toThrow();
  expect(() => proposal([{ ...reference, source: 2 }])).toThrow();
  expect(() => proposal([{ ...reference, url: "http://127.0.0.1" }])).toThrow();
  expect(() => proposal([])).toThrow();
});

test("approval binds one profile, account and bounded regular source with no runtime defaults", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "sidebar policy ")));
  const root = join(home, ".sidebar");
  const grants = join(root, "grants");
  const profile = select({ home, root, grants, bin: join(root, "bin", "sidebar") }, "one");

  if (profile instanceof ClientFailure) throw profile;
  const policy = join(home, "policy.json");
  const source = join(home, "evidence.md");
  const host = { adapter: "local", port, model };

  const input = {
    host,
    sources: [{ title: "Evidence", path: source }],
    senders: ["@avery"],
    channels: ["review"],
    topics: [],
    hours: { days: [1], start: "09:00", end: "17:00", zone: "UTC" },
    limits: { concurrency: 1, seconds: 15, runsPerDay: 2, perRunCents: 0, dailyCents: 0 },
    lookbackHours: 2,
  };

  const grant = (clientId: string, origin = "https://one.invalid") =>
    writeFile(
      profile.file,
      JSON.stringify({
        clientId,
        origin,
        expires: 0,
        tokens: { access_token: "synthetic", refresh_token: "synthetic", expires_in: 0 },
      }),
    );

  try {
    await mkdir(grants, { recursive: true });
    await grant("one");
    await writeFile(source, "Revision A.");
    await writeFile(policy, JSON.stringify(input));
    const record = await propose(profile, policy);
    expect(JSON.stringify(summary(record))).not.toContain(home);
    expect(JSON.stringify(summary(record))).not.toContain(record.key);
    await saveConsent(profile, record);
    expect((await readConsent(profile))?.fingerprint).toBe(record.fingerprint);
    await assertCurrent(profile, record);
    await grant("two");
    expect(await refused(assertCurrent(profile, record).then(() => record))).toBe(true);
    await grant("one", "https://two.invalid");
    expect(await refused(assertCurrent(profile, record).then(() => record))).toBe(true);
    await grant("one");
    await writeFile(source, "Revision B.");
    expect(await refused(sources(record))).toBe(true);
    await writeFile(source, "X".repeat(8193));
    expect(await refused(propose(profile, policy))).toBe(true);
    await rm(source);

    if (process.platform !== "win32") {
      await symlink(policy, source);
      expect(await refused(propose(profile, policy))).toBe(true);
    }

    expect(Schema.is(LocalPolicy)({ ...input, host: { ...host, port: 0 } })).toBe(false);
    expect(Schema.is(LocalPolicy)({ ...input, host: { ...host, adapter: "codex-acp" } })).toBe(
      false,
    );
    expect(
      Schema.is(LocalPolicy)({ ...input, host: { ...host, adapter: "t3", image: "latest" } }),
    ).toBe(false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
