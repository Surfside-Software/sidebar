import { describe, expect, it } from "vitest";
import { visibleThreads } from "../src/app.ts";
import { sampleThreads } from "../src/sample.ts";

describe("inbox", () => {
  const threads = sampleThreads(0);
  it("searches reply sources within the selected channel", () => {
    const search = "  DRAWING SET  ";
    expect(visibleThreads({ threads, search, folder: "review" }).map((t) => t.id)).toEqual([
      "revision",
    ]);
    expect(visibleThreads({ threads, search, folder: "engineering" })).toEqual([]);
  });
  it("keeps open and closed threads distinct", () => {
    expect(visibleThreads({ threads, folder: "Open", search: "scale" })).toHaveLength(0);
    expect(visibleThreads({ threads, folder: "Closed", search: "scale" })).toHaveLength(1);
  });
});
