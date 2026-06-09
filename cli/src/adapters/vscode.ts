/**
 * VS Code (Copilot Chat) adapter
 *
 * Syncs MCP servers to `.vscode/mcp.json`. VS Code is the one tool that uses the
 * `servers` key (NOT `mcpServers`) and a top-level `inputs` array for prompted
 * values — both the `inputs` array and any other keys are preserved on merge.
 * Env-var references use `${env:VAR}` (identical to Cursor). The file is read as
 * JSONC so an existing commented config isn't lost.
 */

import { join } from "node:path";
import type { MCPServer } from "@src/types/models.js";
import { EnvVarTransformer } from "@src/utils/env-var-transformer.js";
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
 * VS Code adapter — MCP only (`.vscode/mcp.json`, `servers` key).
 */
export class VSCodeAdapter extends BaseAdapter {
  static readonly TOOL_NAME = "vscode";
  static readonly DISPLAY_NAME = "VS Code";

  override readonly toolName = VSCodeAdapter.TOOL_NAME;
  override readonly displayName = VSCodeAdapter.DISPLAY_NAME;

  override getCapabilities() {
    return {
      skills: false,
      mcp: true,
      agents: false,
      commands: false,
      instructions: false,
      settings: false,
    };
  }

  override getConfigDir(): string {
    return ".vscode";
  }

  override getConfigPaths(): string[] {
    return [];
  }

  override getMCPConfigPaths(): string[] {
    return [join(this.getConfigDir(), "mcp.json")];
  }

  override getDetectionPaths(): string[] {
    return [join(this.getConfigDir(), "mcp.json")];
  }

  /** Read MCP servers from `.vscode/mcp.json` (the `servers` key). */
  override async readMCPServers(): Promise<MCPServer[]> {
    const mcpPath = await this.getMcpConfigPath();
    const { data: config } = await fileOps.readJSONC<{
      servers?: Record<string, unknown>;
    }>(mcpPath);

    if (!config?.servers || typeof config.servers !== "object") {
      return [];
    }

    const servers: MCPServer[] = [];
    for (const [name, raw] of Object.entries(config.servers)) {
      const rawConfig = raw as Record<string, unknown>;
      // inferMCPType honors an explicit `type` (stdio/http/sse), so a VS Code
      // server declaring `sse` is preserved rather than collapsed to http.
      const type = inferMCPType(rawConfig);

      const server: MCPServer = { name, type, hash: "" };
      // Tag origin so `extra` is only re-emitted by this tool (never leaked
      // cross-tool on write).
      populateCommonMCPFields(server, rawConfig, [], this.config.tool);
      // Normalize env-var syntax (${env:VAR} -> ${VAR}).
      if (server.env) {
        server.env = EnvVarTransformer.fromVSCode(server.env) as Record<
          string,
          string
        >;
      }
      if (server.headers) {
        server.headers = EnvVarTransformer.fromVSCode(server.headers) as Record<
          string,
          string
        >;
      }
      server.hash = hashMCPServer(server);
      servers.push(server);
    }
    return servers;
  }

  /**
   * Write MCP servers under `servers` in `.vscode/mcp.json`, preserving the
   * top-level `inputs` array and any other keys. Emits `${env:VAR}` references.
   */
  override async writeMCPServers(
    servers: MCPServer[],
    options?: MCPWriteOptions,
  ): Promise<WriteResult> {
    const mcpPath = await this.getMcpConfigPath();
    try {
      await fileOps.ensureDir(this.pathResolver.configDirAbsolute());
      const { data } =
        await fileOps.readJSONC<Record<string, unknown>>(mcpPath);
      const config: Record<string, unknown> = data ?? {};
      const existingServers =
        (config.servers as Record<string, Record<string, unknown>>) ?? {};

      const report = classifyMcpWrite(
        Object.keys(existingServers),
        servers.map((s) => s.name),
        options?.strategy,
      );
      // overwrite drops pre-existing target-only servers; merge keeps them.
      if (options?.strategy === "overwrite") {
        for (const name of Object.keys(existingServers))
          delete existingServers[name];
      }

      for (const server of servers) {
        const existing = existingServers[server.name] ?? {};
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
        for (const k of ["command", "args", "env", "url", "headers"]) {
          delete serverConfig[k];
        }

        if (server.type === "stdio") {
          serverConfig.type = "stdio";
          if (server.command) serverConfig.command = server.command;
          if (server.args) serverConfig.args = server.args;
        } else {
          // VS Code distinguishes `sse` from `http` natively.
          serverConfig.type = server.type === "sse" ? "sse" : "http";
          if (server.url) serverConfig.url = server.url;
          if (server.headers) {
            serverConfig.headers = EnvVarTransformer.toVSCode(
              server.headers,
            ) as Record<string, string>;
          }
        }
        if (server.env) {
          serverConfig.env = EnvVarTransformer.toVSCode(server.env) as Record<
            string,
            string
          >;
        }

        existingServers[server.name] = serverConfig;
      }

      config.servers = existingServers;
      await fileOps.writeJSON(mcpPath, config);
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
    const mcpPath = await this.getMcpConfigPath();
    const { data: config } = await fileOps.readJSONC<{
      servers?: Record<string, unknown>;
    }>(mcpPath);
    if (config?.servers && typeof config.servers === "object") {
      delete config.servers[name];
      await fileOps.writeJSON(mcpPath, config);
    }
  }
}
