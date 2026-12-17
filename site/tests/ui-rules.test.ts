import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sources = readdirSync("src", { recursive: true, encoding: "utf8" }).flatMap((file) =>
  /\.(svelte|css)$/.test(file) ? [{ file, body: readFileSync("src/" + file, "utf8") }] : [],
);

const palette = ["#ffffff", "#191916", "#555550", "#deded8", "#a53608", "#f6f6f2"];

it("keeps the website palette in app.css", () => {
  for (const { file, body } of sources) {
    const colors = body.match(/#[a-f\d]{3,8}\b/gi) ?? [];

    expect(colors, file).toEqual(file === "app.css" ? palette : []);
    expect(body, file).not.toMatch(/\b(?:rgba?|hsla?|oklch|linear-gradient|radial-gradient)\(/);
  }
});

it("reserves motion for the exchange and keeps keyboard focus visible", () => {
  for (const { file, body } of sources) {
    expect(body, file).not.toMatch(/outline:\s*(?:none|0)|transition:\s*all/);

    if (file !== "lib/Exchange.svelte") expect(body, file).not.toMatch(/animation:|@keyframes/);
  }

  expect(readFileSync("src/app.css", "utf8")).toContain(":focus-visible");
});

it("keeps the public pages free of tracking and account forms", () => {
  for (const { file, body } of sources) {
    expect(body, file).not.toMatch(/<form\b|<script[^>]*\bsrc=|sendBeacon|\banalytics\b/i);
  }
});
