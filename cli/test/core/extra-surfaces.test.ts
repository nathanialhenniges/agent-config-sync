import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hashSettings,
  instructionBaseKey,
  settingsBaseKey,
  syncExtraSurfaces,
} from "@src/core/extra-surfaces.js";
import type { NormalizedSettings } from "@src/core/settings-mapper.js";
import type { SyncConfig } from "@src/types/config.js";
import type { Manifest, ManifestItem } from "@src/types/manifest.js";
import { hashInstruction } from "@src/utils/hash.js";

const dir = "/proj";

const base = {
  sourceTool: "claude-code" as const,
  projectDir: dir,
  level: "project" as const,
};

function cfg(partial: Partial<SyncConfig>): SyncConfig {
  return { skills: false, mcp: false, ...partial };
}

/** Build a manifest whose `items` hold the provided per-surface base hashes. */
function manifestWith(entries: Record<string, string>): Manifest {
  const items: Record<string, ManifestItem> = {};
  for (const [key, hash] of Object.entries(entries)) {
    items[key] = {
      type: "skill",
      name: key,
      hash,
      last_synced: "2026-01-01T00:00:00.000Z",
      targets: {},
    };
  }
  return { version: "1.0.0", last_synced: "2026-01-01T00:00:00.000Z", items };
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

// github-copilot is the cleanest instruction target for conflict tests: its
// file (.github/copilot-instructions.md) is distinct from the claude-code
// source's CLAUDE.md/AGENTS.md, so source/target are genuinely different files.
const COPILOT_FILE = `${dir}/.github/copilot-instructions.md`;

describe("syncExtraSurfaces — conflict detection (instructions)", () => {
  afterEach(() => mockFs.restore());

  it("overwrites cleanly when the target is unchanged since last sync", async () => {
    // BASE = what was last synced to copilot; the target still holds exactly that.
    const baseContent = "old shared rules\n";
    mockFs({
      [dir]: {
        "CLAUDE.md": "new shared rules\n",
        ".github": { "copilot-instructions.md": baseContent },
      },
    });

    const manifest = manifestWith({
      [instructionBaseKey("github-copilot")]: hashInstruction(baseContent),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["github-copilot"],
      syncConfig: cfg({ instructions: true }),
      manifest,
    });

    const copilot = outcomes.find((o) => o.tool === "github-copilot");
    expect(copilot?.conflict).toBeUndefined();
    expect(copilot?.written).toContain(COPILOT_FILE);
    // Source content wins.
    expect(await readFile(COPILOT_FILE, "utf-8")).toBe("new shared rules\n");
  });

  it("refuses to overwrite a target edited since last sync (conflict)", async () => {
    const baseContent = "old shared rules\n";
    const targetEdited = "locally tweaked rules\n";
    mockFs({
      [dir]: {
        "CLAUDE.md": "new shared rules\n",
        ".github": { "copilot-instructions.md": targetEdited },
      },
    });

    // BASE reflects the older content; the target was independently edited.
    const manifest = manifestWith({
      [instructionBaseKey("github-copilot")]: hashInstruction(baseContent),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["github-copilot"],
      syncConfig: cfg({ instructions: true }),
      manifest,
    });

    const copilot = outcomes.find((o) => o.tool === "github-copilot");
    expect(copilot?.conflict).toBeDefined();
    expect(copilot?.conflict).toContain("modified since last sync");
    expect(copilot?.written).toEqual([]);
    // The local edit is preserved — not clobbered by the source.
    expect(await readFile(COPILOT_FILE, "utf-8")).toBe(targetEdited);
  });

  it("no spurious conflict when source already equals the target content", async () => {
    // Source, target, and BASE all carry the same content.
    const shared = "shared rules\n";
    mockFs({
      [dir]: {
        "CLAUDE.md": shared,
        ".github": { "copilot-instructions.md": shared },
      },
    });

    const manifest = manifestWith({
      [instructionBaseKey("github-copilot")]: hashInstruction(shared),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["github-copilot"],
      syncConfig: cfg({ instructions: true }),
      manifest,
    });

    const copilot = outcomes.find((o) => o.tool === "github-copilot");
    expect(copilot?.conflict).toBeUndefined();
    // Idempotent: nothing written, file untouched.
    expect(copilot?.written).toEqual([]);
    expect(copilot?.unchanged).toContain(COPILOT_FILE);
    expect(await readFile(COPILOT_FILE, "utf-8")).toBe(shared);
  });

  it("force=true overrides a conflict and takes the source", async () => {
    const baseContent = "old shared rules\n";
    mockFs({
      [dir]: {
        "CLAUDE.md": "new shared rules\n",
        ".github": { "copilot-instructions.md": "locally tweaked rules\n" },
      },
    });

    const manifest = manifestWith({
      [instructionBaseKey("github-copilot")]: hashInstruction(baseContent),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["github-copilot"],
      syncConfig: cfg({ instructions: true }),
      manifest,
      force: true,
    });

    const copilot = outcomes.find((o) => o.tool === "github-copilot");
    expect(copilot?.conflict).toBeUndefined();
    expect(copilot?.written).toContain(COPILOT_FILE);
    // Source wins despite the local edit.
    expect(await readFile(COPILOT_FILE, "utf-8")).toBe("new shared rules\n");
  });

  it("greenfield (no manifest base) writes without a false conflict", async () => {
    mockFs({
      [dir]: {
        "CLAUDE.md": "new shared rules\n",
        // Target already has its own content, but there is NO recorded BASE.
        ".github": { "copilot-instructions.md": "pre-existing rules\n" },
      },
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["github-copilot"],
      syncConfig: cfg({ instructions: true }),
      // no manifest → greenfield
    });

    const copilot = outcomes.find((o) => o.tool === "github-copilot");
    expect(copilot?.conflict).toBeUndefined();
    expect(copilot?.written).toContain(COPILOT_FILE);
    expect(await readFile(COPILOT_FILE, "utf-8")).toBe("new shared rules\n");
  });
});

const CODEX_TOML = `${dir}/.codex/config.toml`;

/** Claude settings.json whose deny-list yields a read-only posture. */
function claudeReadOnly(): string {
  return JSON.stringify({ permissions: { deny: ["Bash", "Write", "Edit"] } });
}

/** Codex config.toml string for a given sandbox_mode (drives the posture). */
function codexToml(sandboxMode: string): string {
  return `model = "gpt-5.5"\nsandbox_mode = "${sandboxMode}"\n`;
}

describe("syncExtraSurfaces — conflict detection (settings)", () => {
  afterEach(() => mockFs.restore());

  // Hashes for the postures we use as BASE in the manifest.
  const workspaceWrite: NormalizedSettings = { posture: "workspace-write" };
  const readOnly: NormalizedSettings = { posture: "read-only" };

  it("overwrites cleanly when the target is unchanged since last sync", async () => {
    // Target codex currently holds workspace-write == BASE; source is read-only.
    mockFs({
      [dir]: {
        ".claude": { "settings.json": claudeReadOnly() },
        ".codex": { "config.toml": codexToml("workspace-write") },
      },
    });

    const manifest = manifestWith({
      [settingsBaseKey("codex")]: hashSettings(workspaceWrite),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["codex"],
      syncConfig: cfg({ settings: true }),
      manifest,
    });

    const codex = outcomes.find((o) => o.tool === "codex");
    expect(codex?.conflict).toBeUndefined();
    expect(codex?.written).toContain(CODEX_TOML);
    // Source (read-only) wins.
    const toml = await readFile(CODEX_TOML, "utf-8");
    expect(toml).toContain('sandbox_mode = "read-only"');
  });

  it("refuses to overwrite a target edited since last sync (conflict)", async () => {
    // BASE was read-only, but the target was independently bumped to
    // workspace-write; the incoming source is read-only (differs from target).
    mockFs({
      [dir]: {
        ".claude": { "settings.json": claudeReadOnly() },
        ".codex": { "config.toml": codexToml("workspace-write") },
      },
    });

    const manifest = manifestWith({
      [settingsBaseKey("codex")]: hashSettings(readOnly),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["codex"],
      syncConfig: cfg({ settings: true }),
      manifest,
    });

    const codex = outcomes.find((o) => o.tool === "codex");
    expect(codex?.conflict).toBeDefined();
    expect(codex?.conflict).toContain("modified since last sync");
    expect(codex?.written).toEqual([]);
    // The local edit (workspace-write) is preserved.
    const toml = await readFile(CODEX_TOML, "utf-8");
    expect(toml).toContain('sandbox_mode = "workspace-write"');
    expect(toml).not.toContain('sandbox_mode = "read-only"');
  });

  it("no spurious conflict when source already equals the target settings", async () => {
    // Source, target, and BASE all express read-only.
    mockFs({
      [dir]: {
        ".claude": { "settings.json": claudeReadOnly() },
        ".codex": { "config.toml": codexToml("read-only") },
      },
    });

    const manifest = manifestWith({
      [settingsBaseKey("codex")]: hashSettings(readOnly),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["codex"],
      syncConfig: cfg({ settings: true }),
      manifest,
    });

    const codex = outcomes.find((o) => o.tool === "codex");
    expect(codex?.conflict).toBeUndefined();
    // Posture already matches → write is a no-op idempotent merge.
    const toml = await readFile(CODEX_TOML, "utf-8");
    expect(toml).toContain('sandbox_mode = "read-only"');
  });

  it("force=true overrides a conflict and takes the source", async () => {
    mockFs({
      [dir]: {
        ".claude": { "settings.json": claudeReadOnly() },
        ".codex": { "config.toml": codexToml("workspace-write") },
      },
    });

    const manifest = manifestWith({
      [settingsBaseKey("codex")]: hashSettings(readOnly),
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["codex"],
      syncConfig: cfg({ settings: true }),
      manifest,
      force: true,
    });

    const codex = outcomes.find((o) => o.tool === "codex");
    expect(codex?.conflict).toBeUndefined();
    expect(codex?.written).toContain(CODEX_TOML);
    // Source (read-only) wins despite the local edit.
    const toml = await readFile(CODEX_TOML, "utf-8");
    expect(toml).toContain('sandbox_mode = "read-only"');
  });

  it("greenfield (no manifest base) writes without a false conflict", async () => {
    mockFs({
      [dir]: {
        ".claude": { "settings.json": claudeReadOnly() },
        // Target already has its own posture, but there is NO recorded BASE.
        ".codex": { "config.toml": codexToml("workspace-write") },
      },
    });

    const outcomes = await syncExtraSurfaces({
      ...base,
      targetTools: ["codex"],
      syncConfig: cfg({ settings: true }),
      // no manifest → greenfield
    });

    const codex = outcomes.find((o) => o.tool === "codex");
    expect(codex?.conflict).toBeUndefined();
    expect(codex?.written).toContain(CODEX_TOML);
    const toml = await readFile(CODEX_TOML, "utf-8");
    expect(toml).toContain('sandbox_mode = "read-only"');
  });
});
