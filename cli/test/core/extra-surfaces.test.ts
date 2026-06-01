import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncExtraSurfaces } from "@src/core/extra-surfaces.js";
import type { SyncConfig } from "@src/types/config.js";

const dir = "/proj";

const base = {
  sourceTool: "claude-code" as const,
  projectDir: dir,
  level: "project" as const,
};

function cfg(partial: Partial<SyncConfig>): SyncConfig {
  return { skills: false, mcp: false, ...partial };
}

describe("syncExtraSurfaces (claude-code -> codex)", () => {
  afterEach(() => mockFs.restore());

  describe("instructions", () => {
    beforeEach(() => {
      mockFs({
        [dir]: {
          "CLAUDE.md": "# Project rules\nBe concise.\n",
          ".codex": {},
        },
      });
    });

    it("canonicalizes AGENTS.md and converts the source CLAUDE.md to @import", async () => {
      const outcomes = await syncExtraSurfaces({
        ...base,
        targetTools: ["codex"],
        syncConfig: cfg({ instructions: true }),
      });

      expect(outcomes.every((o) => !o.skipped)).toBe(true);
      // canonical content lands in AGENTS.md (read natively by Codex)
      expect(await readFile(`${dir}/AGENTS.md`, "utf-8")).toBe(
        "# Project rules\nBe concise.\n",
      );
      // the Claude source's own CLAUDE.md becomes a single-source @import
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe("@AGENTS.md\n");
    });

    it("dry-run writes nothing", async () => {
      const outcomes = await syncExtraSurfaces({
        ...base,
        targetTools: ["codex"],
        syncConfig: cfg({ instructions: true }),
        dryRun: true,
      });

      const codex = outcomes.find((o) => o.tool === "codex");
      expect(codex?.written).toEqual(["AGENTS.md"]);
      await expect(readFile(`${dir}/AGENTS.md`, "utf-8")).rejects.toThrow();
    });
  });

  it("skips instructions when the source has none", async () => {
    mockFs({ [dir]: { ".codex": {} } });
    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["codex"],
      syncConfig: cfg({ instructions: true }),
    });
    expect(outcomes[0]!.skipped).toContain("no instruction file");
  });

  describe("settings", () => {
    it("maps a Claude read-only deny into Codex sandbox_mode", async () => {
      mockFs({
        [dir]: {
          ".claude": {
            "settings.json": JSON.stringify({
              permissions: { deny: ["Bash", "Write", "Edit"] },
            }),
          },
          ".codex": {
            "config.toml": 'model = "gpt-5.5"\n',
          },
        },
      });

      const outcomes = await syncExtraSurfaces({
        ...base,
        targetTools: ["codex"],
        syncConfig: cfg({ settings: true }),
      });

      const codex = outcomes.find((o) => o.tool === "codex");
      expect(codex?.written).toContain(`${dir}/.codex/config.toml`);

      const toml = await readFile(`${dir}/.codex/config.toml`, "utf-8");
      expect(toml).toContain('sandbox_mode = "read-only"');
      expect(toml).toContain('approval_policy = "untrusted"');
      // existing keys are preserved (merge, not clobber)
      expect(toml).toContain('model = "gpt-5.5"');
    });

    it("skips a target with no settings capability", async () => {
      mockFs({
        [dir]: {
          ".claude": {
            "settings.json": JSON.stringify({ permissions: { allow: [] } }),
          },
        },
      });

      const outcomes = await syncExtraSurfaces({
        ...base,
        targetTools: ["cursor"],
        syncConfig: cfg({ settings: true }),
      });
      expect(outcomes[0]!.skipped).toContain("does not support settings");
    });
  });
});
