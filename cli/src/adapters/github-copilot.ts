/**
 * GitHub Copilot adapter
 *
 * Syncs repository custom instructions to `.github/copilot-instructions.md`
 * (read by Copilot in the editor and on github.com). Copilot's CLI MCP config
 * (`~/.copilot/mcp-config.json`, user-global) is intentionally out of scope for
 * now — VS Code owns the project MCP file, so the two never collide.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BridgeResult } from "@src/core/instruction-bridge.js";
import type { MCPServer } from "@src/types/models.js";
import { atomicWrite } from "@src/utils/atomic-write.js";
import * as fileOps from "@src/utils/file-ops.js";
import type { WriteResult } from "./base.js";
import { BaseAdapter } from "./base.js";

/**
 * GitHub Copilot adapter — instructions only (`.github/copilot-instructions.md`).
 */
export class GitHubCopilotAdapter extends BaseAdapter {
  static readonly TOOL_NAME = "github-copilot";
  static readonly DISPLAY_NAME = "GitHub Copilot";

  override readonly toolName = GitHubCopilotAdapter.TOOL_NAME;
  override readonly displayName = GitHubCopilotAdapter.DISPLAY_NAME;

  override getCapabilities() {
    return {
      skills: false,
      mcp: false,
      agents: false,
      commands: false,
      instructions: true,
      settings: false,
    };
  }

  override getConfigDir(): string {
    return ".github";
  }

  override getConfigPaths(): string[] {
    return [];
  }

  // Copilot MCP is out of scope; satisfy the abstract contract as no-ops.
  // (capabilities.mcp = false, so these are never invoked by the engine.)
  override getMCPConfigPaths(): string[] {
    return [];
  }
  override async readMCPServers(): Promise<MCPServer[]> {
    return [];
  }
  override async writeMCPServers(_servers: MCPServer[]): Promise<WriteResult> {
    return { success: true, count: 0 };
  }
  override async deleteMCPServer(_name: string): Promise<void> {
    /* no-op */
  }

  override getInstructionPaths(): string[] {
    return [join(this.getConfigDir(), "copilot-instructions.md")];
  }

  override getDetectionPaths(): string[] {
    return this.getInstructionPaths();
  }

  private instructionPath(): string {
    return this.resolvePath(this.getInstructionPaths()[0]!);
  }

  async readInstructions(): Promise<string | null> {
    try {
      return await readFile(this.instructionPath(), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Write `.github/copilot-instructions.md` directly (plain markdown). */
  async writeInstructions(content: string): Promise<BridgeResult> {
    const canonicalPath = this.instructionPath();
    const desired = `${content.replace(/\s+$/, "")}\n`;

    let existing: string | null = null;
    try {
      existing = await readFile(canonicalPath, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    if (existing === desired) {
      return {
        canonicalPath,
        written: [],
        unchanged: [canonicalPath],
        warnings: [],
        strategy: "import",
      };
    }
    await fileOps.ensureDir(dirname(canonicalPath));
    await atomicWrite(canonicalPath, desired);
    return {
      canonicalPath,
      written: [canonicalPath],
      unchanged: [],
      warnings: [],
      strategy: "import",
    };
  }
}
