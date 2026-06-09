import mockFs from "mock-fs";
import { describe, it, expect, afterEach } from "vitest";
import type { SourceData } from "@src/commands/sync.js";
import { loadPlanFile, findStaleOperations } from "@src/core/plan-file.js";
import type { Operation, SyncPlan } from "@src/types/plan.js";

function plan(diffs: SyncPlan["diffs"]): SyncPlan {
  return { source_tool: "claude-code", diffs } as unknown as SyncPlan;
}
function src(partial: Partial<SourceData>): SourceData {
  return { skills: [], mcpServers: [], agents: [], commands: [], ...partial };
}
function createOp(name: string, newHash: string): Operation {
  return { type: "create", itemType: "skill", name, description: "", newHash };
}

describe("loadPlanFile", () => {
  afterEach(() => mockFs.restore());

  it("loads a valid plan JSON into a SyncPlan", async () => {
    mockFs({
      "/p.json": JSON.stringify(
        plan({
          cursor: {
            tool: "cursor",
            toCreate: [],
            toUpdate: [],
            toDelete: [],
            toSkip: [],
          },
        }),
      ),
    });
    const p = await loadPlanFile("/p.json");
    expect(p.source_tool).toBe("claude-code");
    expect(p.diffs.cursor).toBeDefined();
  });

  it("throws a clear error when the file is missing", async () => {
    mockFs({});
    await expect(loadPlanFile("/nope.json")).rejects.toThrow(/not found/i);
  });

  it("throws when the file is not valid JSON", async () => {
    mockFs({ "/bad.json": "{ not json" });
    await expect(loadPlanFile("/bad.json")).rejects.toThrow(/json/i);
  });

  it("throws when the JSON is not a sync plan (no diffs)", async () => {
    mockFs({ "/x.json": JSON.stringify({ hello: 1 }) });
    await expect(loadPlanFile("/x.json")).rejects.toThrow(/sync plan/i);
  });
});

describe("findStaleOperations", () => {
  const aPlan = plan({
    cursor: {
      tool: "cursor",
      toCreate: [createOp("a", "h1")],
      toUpdate: [],
      toDelete: [],
      toSkip: [],
    },
  });

  it("returns empty when current source hashes match the plan", () => {
    const stale = findStaleOperations(
      aPlan,
      src({ skills: [{ name: "a", content: "", hash: "h1" }] }),
    );
    expect(stale).toEqual([]);
  });

  it("flags an operation whose source item changed since the plan", () => {
    const stale = findStaleOperations(
      aPlan,
      src({ skills: [{ name: "a", content: "", hash: "h2" }] }),
    );
    expect(stale).toEqual([{ itemType: "skill", name: "a" }]);
  });

  it("flags an operation whose source item was removed since the plan", () => {
    const stale = findStaleOperations(aPlan, src({ skills: [] }));
    expect(stale).toEqual([{ itemType: "skill", name: "a" }]);
  });

  it("ignores operations without a newHash (e.g. deletes)", () => {
    const delPlan = plan({
      cursor: {
        tool: "cursor",
        toCreate: [],
        toUpdate: [],
        toDelete: [
          { type: "delete", itemType: "skill", name: "x", description: "" },
        ],
        toSkip: [],
      },
    });
    expect(findStaleOperations(delPlan, src({}))).toEqual([]);
  });
});
