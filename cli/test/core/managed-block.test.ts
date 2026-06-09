import { describe, it, expect } from "vitest";
import {
  upsertManagedBlock,
  removeManagedBlock,
  hasManagedBlock,
} from "@src/core/managed-block.js";

describe("managed-block", () => {
  it("inserts a block into empty content", () => {
    const out = upsertManagedBlock("", "foo\nbar");
    expect(out).toContain("# >>> acs managed >>>");
    expect(out).toContain("foo");
    expect(out).toContain("# <<< acs managed <<<");
    expect(hasManagedBlock(out)).toBe(true);
  });

  it("appends to existing content without touching it", () => {
    const out = upsertManagedBlock("node_modules\n", "dist");
    expect(out.startsWith("node_modules\n")).toBe(true);
    expect(out).toContain("dist");
  });

  it("is idempotent — replaces the block rather than duplicating", () => {
    const once = upsertManagedBlock("keep\n", "v1");
    const twice = upsertManagedBlock(once, "v2");
    expect((twice.match(/# >>> acs managed >>>/g) ?? []).length).toBe(1);
    expect(twice).toContain("v2");
    expect(twice).not.toContain("v1");
    expect(twice).toContain("keep");
  });

  it("removes the block and preserves surrounding content", () => {
    const withBlock = upsertManagedBlock("keep-me\n", "managed-line");
    const removed = removeManagedBlock(withBlock);
    expect(hasManagedBlock(removed)).toBe(false);
    expect(removed).toContain("keep-me");
    expect(removed).not.toContain("managed-line");
  });
});
