import { readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { article, docs, markdown } from "#lib/docs.server.ts";
import { llmsFull } from "#lib/llms.ts";

it("includes every current guide and leaves historical material on GitHub", () => {
  const files = readdirSync("../docs").filter(
    (name) => name.endsWith(".md") && name !== "PRD.md" && name !== "pilot.md",
  );

  expect(docs.map((doc) => doc.slug + ".md").sort()).toEqual(files.sort());
  expect(article("wake").html).toContain("/blob/v0.1.0/docs/pilot.md");
  expect(() => markdown("pilot")).toThrow();
});

it("resolves Markdown links for agents without rewriting code examples", () => {
  const full = llmsFull();

  for (const doc of docs) {
    const raw = markdown(doc.slug);

    expect(full).toContain(raw);
    expect(raw.match(/```[\s\S]*?```/g)).toEqual(doc.source.match(/```[\s\S]*?```/g));
    expect(raw).not.toMatch(/\]\((?:\.\.\/|#|[\w-]+\.md)/);
  }

  expect(full).toContain("https://sidebar.run/docs/deployment.md#offline-export-and-recovery");
  expect(full).toContain("/blob/v0.1.0/src/hosting.ts");
  expect(full).not.toMatch(
    /(?:signed image|npm launcher and GitHub binaries|npm packages and [^\n]+)\s+\(?available from\s+v0\.1\.0/i,
  );
  expect(markdown("client")).toContain("Neither is available yet");
  expect(markdown("release")).toContain("Neither is available yet");
  expect(markdown("deployment")).toContain("use the local build below");
});
