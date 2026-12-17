import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { article, docs, markdown } from "#lib/docs.server.ts";
import { llmsFull } from "#lib/llms.ts";

it("includes every current guide and leaves historical material on GitHub", () => {
  const files = readdirSync("../docs").filter(
    (name) => name.endsWith(".md") && name !== "PRD.md" && name !== "pilot.md",
  );

  expect(docs.map((doc) => doc.slug + ".md").sort()).toEqual(files.sort());
  expect(article("wake").html).toContain("/blob/v0.1.1/docs/pilot.md");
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
  expect(full).toContain("/blob/v0.1.1/src/hosting.ts");
});

it("publishes the checked-in guides without changing the install instructions", () => {
  for (const guide of docs) {
    expect(guide.source, guide.slug).toBe(readFileSync(`../docs/${guide.slug}.md`, "utf8"));
  }

  const install = "npx @surfside-software/sidebar@0.1.1 install";
  expect(readFileSync("../README.md", "utf8")).toContain(install);
  expect(markdown("client")).toContain(install);
  expect(markdown("release")).toContain(
    "npm pack --ignore-scripts @surfside-software/sidebar@0.1.1",
  );
  expect(markdown("deployment")).toContain("git clone --depth 1 --branch v0.1.0");
  expect(llmsFull()).not.toMatch(
    /npm packages are awaiting approval|until the npm release|planned npm package/i,
  );
  expect(markdown("deployment")).toContain("docker compose up -d --build --wait");
  expect(markdown("release")).toContain("SHA256SUMS.sigstore.json");
  expect(markdown("release")).toMatch(/ghcr\.io\/surfside-software\/sidebar@sha256:[0-9a-f]{64}/);
  expect(markdown("deployment")).toContain("docker compose -f compose.yaml -f compose.image.yaml");
  expect(llmsFull()).not.toMatch(
    /(?:image|GHCR) (?:is |are )?(?:not published|unavailable)|no GHCR image/i,
  );
});
