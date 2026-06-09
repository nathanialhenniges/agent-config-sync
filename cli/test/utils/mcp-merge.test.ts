import { describe, it, expect } from "vitest";
import { classifyMcpWrite } from "@src/utils/mcp-merge.js";

describe("classifyMcpWrite", () => {
  it("merge: target-only servers are preserved, same-named are clobbered", () => {
    const r = classifyMcpWrite(["A", "B"], ["A", "C"]); // default merge
    expect(r.clobbered).toEqual(["A"]);
    expect(r.preserved).toEqual(["B"]);
    expect(r.removed).toEqual([]);
  });

  it("overwrite: target-only servers are removed, none preserved", () => {
    const r = classifyMcpWrite(["A", "B"], ["A", "C"], "overwrite");
    expect(r.clobbered).toEqual(["A"]);
    expect(r.removed).toEqual(["B"]);
    expect(r.preserved).toEqual([]);
  });

  it("reports nothing when the target was empty", () => {
    const r = classifyMcpWrite([], ["A"]);
    expect(r).toEqual({ preserved: [], clobbered: [], removed: [] });
  });

  it("defaults to merge when no strategy is given", () => {
    expect(classifyMcpWrite(["B"], []).preserved).toEqual(["B"]);
    expect(classifyMcpWrite(["B"], [], "overwrite").removed).toEqual(["B"]);
  });

  it("preserves source ordering of the existing names", () => {
    const r = classifyMcpWrite(["z", "a", "m"], ["a"]);
    expect(r.preserved).toEqual(["z", "m"]);
    expect(r.clobbered).toEqual(["a"]);
  });
});
