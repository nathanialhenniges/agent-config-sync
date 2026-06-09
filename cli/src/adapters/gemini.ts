/**
 * Gemini CLI adapter
 *
 * Syncs MCP servers under the `mcpServers` key of `.gemini/settings.json`
 * (merge-preserving: other settings and unknown per-server fields like
 * `trust`/`timeout`/`includeTools` are kept) and the `GEMINI.md` instruction
 * file, which Gemini reads natively. Gemini accepts `${VAR}` env-var references,
 * so MCP env values pass through in the normalized form.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BridgeResult } from "@src/core/instruction-bridge.js";
import type { MCPServer } from "@src/types/models.js";
import { atomicWrite } from "@src/utils/atomic-write.js";
import * as fileOps from "@src/utils/file-ops.js";
import { hashMCPServer } from "@src/utils/hash.js";
import {
  classifyMcpWrite,
  type MCPWriteOptions,
} from "@src/utils/mcp-merge.js";
import { inferMCPType, populateCommonMCPFields } from "@src/utils/mcp-utils.js";
import type { WriteResult } from "./base.js";
import { BaseAdapter } from "./base.js";

/**
 * Gemini CLI adapter — MCP (`.gemini/settings.json`) + instructions (`GEMINI.md`).
 */
export class GeminiAdapter extends BaseAdapter {
  static readonly TOOL_NAME = "gemini";
  static readonly DISPLAY_NAME = "Gemini CLI";

  override readonly toolName = GeminiAdapter.TOOL_NAME;
  override readonly displayName = GeminiAdapter.DISPLAY_NAME;

  override getCapabilities() {
    return {
      skills: false,
      mcp: true,
      agents: false,
      commands: false,
      instructions: true,
      settings: false,
    };
  }

  override getConfigDir(): string {
    return ".gemini";
  }

  override getConfigPaths(): string[] {
    return [];
  }

  override getMCPConfigPaths(): string[] {
    return [join(this.getConfigDir(), "settings.json")];
  }

  /** Gemini reads `GEMINI.md` (project root) or `~/.gemini/GEMINI.md` (user). */
  override getInstructionPaths(): string[] {
    return this.config.level === "user"
      ? [join(this.getConfigDir(), "GEMINI.md")]
      : ["GEMINI.md"];
  }

  override getDetectionPaths(): string[] {
    return ["GEMINI.md", join(this.getConfigDir(), "settings.json")];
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

  /** Write `GEMINI.md` directly (read natively; no `@import` bridge needed). */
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

  /** Read MCP servers from `.gemini/settings.json` (`mcpServers` key). */
  override async readMCPServers(): Promise<MCPServer[]> {
    const settingsPath = await this.getMcpConfigPath();
    const settings = await fileOps.readJSON<{
      mcpServers?: Record<string, unknown>;
    }>(settingsPath);

    if (!settings?.mcpServers || typeof settings.mcpServers !== "object") {
      return [];
    }

    const servers: MCPServer[] = [];
    for (const [name, raw] of Object.entries(settings.mcpServers)) {
      const rawConfig = raw as Record<string, unknown>;
      let type = inferMCPType(rawConfig);
      // Gemini uses `httpUrl` (HTTP streaming) and `url` (SSE) for remote
      // servers — preserve that distinction rather than collapsing both to http.
      if (!rawConfig.command) {
        if (typeof rawConfig.httpUrl === "string") type = "http";
        else if (typeof rawConfig.url === "string") type = "sse";
      }
      const server: MCPServer = { name, type, hash: "" };
      // `httpUrl` is consumed here (mapped to url), so keep it out of `extra`.
      // Tag origin so `extra` (e.g. `trust`/`includeTools`) is only re-emitted
      // by Gemini itself, never leaked into another tool's config on write.
      populateCommonMCPFields(server, rawConfig, ["httpUrl"], this.config.tool);
      if (!server.url && typeof rawConfig.httpUrl === "string") {
        server.url = rawConfig.httpUrl;
      }
      server.hash = hashMCPServer(server);
      servers.push(server);
    }
    return servers;
  }

  /**
   * Write MCP servers under `mcpServers` in `.gemini/settings.json`, preserving
   * all other settings and any unknown per-server fields.
   */
  override async writeMCPServers(
    servers: MCPServer[],
    options?: MCPWriteOptions,
  ): Promise<WriteResult> {
    const settingsPath = await this.getMcpConfigPath();
    try {
      await fileOps.ensureDir(this.pathResolver.configDirAbsolute());
      const settings =
        (await fileOps.readJSON<Record<string, unknown>>(settingsPath)) ?? {};
      const mcpServers =
        (settings.mcpServers as Record<string, Record<string, unknown>>) ?? {};

      const report = classifyMcpWrite(
        Object.keys(mcpServers),
        servers.map((s) => s.name),
        options?.strategy,
      );
      // overwrite drops pre-existing target-only servers; merge keeps them.
      if (options?.strategy === "overwrite") {
        for (const name of Object.keys(mcpServers)) delete mcpServers[name];
      }

      for (const server of servers) {
        const existing = mcpServers[server.name] ?? {};
        // Merge the target's existing entry with the source's carried-through
        // fields (source wins), then reset the managed connection fields.
        // Origin-gate the source `extra`: only re-emit it when it came from THIS
        // tool, so a different tool's keys never leak in. The target's own
        // existing keys are always preserved.
        const serverConfig: Record<string, unknown> = {
          ...existing,
          ...(server.extraFrom === this.config.tool
            ? (server.extra ?? {})
            : {}),
        };
        // Reset managed connection fields; keep extras (trust, timeout, ...).
        for (const k of [
          "command",
          "args",
          "env",
          "url",
          "httpUrl",
          "headers",
        ]) {
          delete serverConfig[k];
        }

        if (server.command) serverConfig.command = server.command;
        if (server.args) serverConfig.args = server.args;
        if (server.env) serverConfig.env = server.env; // Gemini accepts ${VAR}
        if (server.url) {
          if (server.type === "http") serverConfig.httpUrl = server.url;
          else serverConfig.url = server.url;
        }
        if (server.headers) serverConfig.headers = server.headers;

        mcpServers[server.name] = serverConfig;
      }

      settings.mcpServers = mcpServers;
      await fileOps.writeJSON(settingsPath, settings);
      return { success: true, count: servers.length, ...report };
    } catch (error) {
      return {
        success: false,
        count: 0,
        error:
          error instanceof Error
            ? error.message
            : "Unknown error writing MCP servers",
      };
    }
  }

  override async deleteMCPServer(name: string): Promise<void> {
    const settingsPath = await this.getMcpConfigPath();
    const settings = await fileOps.readJSON<{
      mcpServers?: Record<string, unknown>;
    }>(settingsPath);
    if (settings?.mcpServers && typeof settings.mcpServers === "object") {
      delete settings.mcpServers[name];
      await fileOps.writeJSON(settingsPath, settings);
    }
  }
}
