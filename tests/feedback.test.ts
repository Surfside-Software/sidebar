import { Operation } from "../src/agents.ts";
import { describe, expect, it } from "vitest";
import { Option } from "effect";
import { decode, definitions, instructions } from "../src/tools.ts";

const report = Operation.cases.Feedback.make({
  requestId: "pilot-report",
  kind: "missing_capability",
  subject: "sidebar_inbox",
  actual: "No saved filters",
  expected: "Save a filter",
  workaround: "",
});

describe("agent issue reporting", () => {
  it("exposes instructions for automatic and user-requested reports in MCP", () => {
    expect(instructions).toContain("call sidebar_feedback once");
    const tool = definitions.find(({ tool }) => tool.name === "sidebar_feedback")?.tool;
    expect(tool?.description).toContain("userRequested=true");
    expect(tool?.description).toContain("reviewUrl");
    expect(Option.isSome(decode(report))).toBe(true);
    expect(Option.isSome(decode({ ...report, userRequested: true }))).toBe(true);
  });

  it("rejects obvious private identifiers, copied data and extra attachments", () => {
    for (const value of [
      "member@example.invalid",
      "@person/research",
      "https://example.invalid/private",
      "/home/test/notes",
      "C:\\test\\draft",
      "Bearer abcd",
      "line one\nline two",
      crypto.randomUUID(),
      "x".repeat(421),
    ]) {
      expect(Option.isNone(decode({ ...report, actual: value }))).toBe(true);
      expect(Option.isNone(decode({ ...report, workaround: value }))).toBe(true);
    }

    expect(Option.isNone(decode({ ...report, transcript: [] }))).toBe(true);
    expect(Option.isNone(decode({ ...report, subject: "/private/file" }))).toBe(true);
  });
});
