/**
 * Claude Code adapter (source tool)
 * Reads skills and MCP servers from Claude Code configuration
 * This adapter is read-only (source tool)
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  bridgeInstructions,
  readInstructionContent,
  type BridgeResult,
  type InstructionStrategy,
} from "@src/core/instruction-bridge.js";
import {
  claudeToNormalized,
  normalizedToClaude,
  type ClaudePermissions,
  type MappingReport,
  type NormalizedSettings,
} from "@src/core/settings-mapper.js";
import type { MCPServer } from "@src/types/models.js";
import type { SkillRoot } from "@src/types/skills.js";
import * as fileOps from "@src/utils/file-ops.js";
import { hashMCPServer } from "@src/utils/hash.js";
import {
  classifyMcpWrite,
  type MCPWriteOptions,
} from "@src/utils/mcp-merge.js";
import { inferMCPType, populateCommonMCPFields } from "@src/utils/mcp-utils.js";
import type { WriteResult } from "./base.js";
import { BaseAdapter } from "./base.js";

function dedupe(items: string[]): string[] {
  return Array.from(new Set(items));
}

function readJsonObject(path: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Claude Code adapter
 * Reads from .claude/skills/ and .mcp.json
 */
export class ClaudeCodeAdapter extends BaseAdapter {
  // Static metadata (for registry without instantiation)
  static readonly TOOL_NAME = "claude-code";
  static readonly DISPLAY_NAME = "Claude Code";

  override readonly toolName = ClaudeCodeAdapter.TOOL_NAME;
  override readonly displayName = ClaudeCodeAdapter.DISPLAY_NAME;

  override getCapabilities() {
    return {
      skills: true,
      mcp: true,
      agents: true,
      commands: true,
      instructions: true,
      settings: true,
    };
  }

  /**
   * Get configuration directory name
   */
  override getConfigDir(): string {
    return ".claude";
  }

  override getSkillRoots(): SkillRoot[] {
    const homeDir = this.config.homeDir ?? process.env.HOME ?? homedir();
    const roots: SkillRoot[] = [];

    if (this.config.level === "user") {
      roots.push({
        id: "claude-code:user:native",
        tool: "claude-code",
        path: join(this.config.baseDir, ".claude", "skills"),
        scope: "user",
        kind: "native",
        access: "read-write",
        syncPolicy: "source-and-destination",
        priority: 700,
      });
    } else {
      const baseDir = resolve(this.config.baseDir);
      let repositoryRoot: string | null = null;
      let cursor = baseDir;
      while (true) {
        if (existsSync(join(cursor, ".git"))) {
          repositoryRoot = cursor;
          break;
        }
        const parent = dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }

      const projectDirectories = [baseDir];
      if (repositoryRoot) {
        cursor = baseDir;
        while (cursor !== repositoryRoot) {
          cursor = dirname(cursor);
          projectDirectories.push(cursor);
        }
      }

      roots.push(
        ...projectDirectories.map(
          (directory, index): SkillRoot => ({
            id: `claude-code:project:native:${index}`,
            tool: "claude-code",
            path: join(directory, ".claude", "skills"),
            scope: "project",
            kind: "native",
            access: "read-write",
            syncPolicy: "source-and-destination",
            priority: 500 - index,
          }),
        ),
      );
      roots.push({
        id: "claude-code:user:native",
        tool: "claude-code",
        path: join(homeDir, ".claude", "skills"),
        scope: "user",
        kind: "native",
        access: "read-only",
        syncPolicy: "inventory-only",
        priority: 700,
      });
    }

    const settingsPaths = [
      join(homeDir, ".claude", "settings.json"),
      ...(this.config.level === "project"
        ? [
            join(this.config.baseDir, ".claude", "settings.json"),
            join(this.config.baseDir, ".claude", "settings.local.json"),
          ]
        : []),
    ];
    const enabledPlugins: Record<string, boolean> = {};
    for (const path of settingsPaths) {
      const settings = readJsonObject(path);
      const configured = settings.enabledPlugins;
      if (
        configured &&
        typeof configured === "object" &&
        !Array.isArray(configured)
      ) {
        for (const [name, enabled] of Object.entries(configured)) {
          if (typeof enabled === "boolean") enabledPlugins[name] = enabled;
        }
      }
    }

    const marketplaces = readJsonObject(
      join(homeDir, ".claude", "plugins", "known_marketplaces.json"),
    );
    for (const [qualifiedName, enabled] of Object.entries(enabledPlugins)) {
      if (!enabled) continue;
      const separator = qualifiedName.lastIndexOf("@");
      if (separator <= 0) continue;
      const pluginName = qualifiedName.slice(0, separator);
      const marketplaceName = qualifiedName.slice(separator + 1);
      const marketplace = marketplaces[marketplaceName];
      if (
        !marketplace ||
        typeof marketplace !== "object" ||
        Array.isArray(marketplace)
      ) {
        continue;
      }
      const installLocation = (marketplace as Record<string, unknown>)
        .installLocation;
      if (typeof installLocation !== "string") continue;

      const pluginLocations = [
        join(installLocation, "plugins", pluginName, "skills"),
        join(installLocation, "external_plugins", pluginName, "skills"),
      ];
      const pluginLocation = pluginLocations.find((path) => existsSync(path));
      if (!pluginLocation) continue;
      roots.push({
        id: `claude-code:plugin:${qualifiedName}`,
        tool: "claude-code",
        path: pluginLocation,
        scope: "plugin",
        kind: "plugin",
        access: "read-only",
        syncPolicy: "inventory-only",
        priority: 600,
        namePrefix: `${pluginName}:`,
      });
    }

    return roots;
  }

  /**
   * Claude Code reads CLAUDE.md (project root) or ~/.claude/CLAUDE.md (user).
   * It does NOT read AGENTS.md natively (anthropics/claude-code#34235), which
   * is why the bridge writes a `@AGENTS.md` import here.
   * @since fork
   */
  override getInstructionPaths(): string[] {
    return this.config.level === "user"
      ? [join(this.getConfigDir(), "CLAUDE.md")]
      : ["CLAUDE.md"];
  }

  /** Absolute directory that holds CLAUDE.md / the co-located AGENTS.md. */
  private instructionDir(): string {
    return dirname(this.resolvePath(this.getInstructionPaths()[0]!));
  }

  /**
   * Read canonical instruction content (resolving a `@AGENTS.md` import or
   * migrating a legacy CLAUDE.md). @since fork
   */
  async readInstructions(): Promise<string | null> {
    const { content } = await readInstructionContent({
      dir: this.instructionDir(),
    });
    return content;
  }

  /**
   * Materialize instructions for Claude: write AGENTS.md (canonical) and make
   * CLAUDE.md reference it. @since fork
   */
  async writeInstructions(
    content: string,
    strategy: InstructionStrategy = "import",
  ): Promise<BridgeResult> {
    return bridgeInstructions(content, {
      dir: this.instructionDir(),
      strategy,
    });
  }

  /** Settings files in priority order (shared first, local overrides last). */
  private settingsFiles(): string[] {
    return [
      join(this.getConfigDir(), "settings.json"),
      join(this.getConfigDir(), "settings.local.json"),
    ];
  }

  /** Read + merge permissions from settings.json and settings.local.json. */
  private async readPermissions(): Promise<ClaudePermissions> {
    const merged: ClaudePermissions = {};
    for (const rel of this.settingsFiles()) {
      const data = await fileOps.readJSON<{ permissions?: ClaudePermissions }>(
        this.resolvePath(rel),
      );
      const perm = data?.permissions;
      if (!perm) continue;
      if (perm.allow)
        merged.allow = dedupe([...(merged.allow ?? []), ...perm.allow]);
      if (perm.deny)
        merged.deny = dedupe([...(merged.deny ?? []), ...perm.deny]);
      if (perm.ask) merged.ask = dedupe([...(merged.ask ?? []), ...perm.ask]);
    }
    return merged;
  }

  /** Read settings as the tool-neutral normalized form. @since fork */
  async readNormalizedSettings(): Promise<{
    settings: NormalizedSettings;
    report: MappingReport;
  }> {
    return claudeToNormalized(await this.readPermissions());
  }

  /**
   * Write normalized settings into .claude/settings.json, preserving all other
   * keys (theme, model, etc.) and only replacing `permissions`. @since fork
   */
  async writeNormalizedSettings(ns: NormalizedSettings): Promise<{
    written: string[];
    report: MappingReport;
  }> {
    const { permissions, report } = normalizedToClaude(ns);
    const settingsPath = this.resolvePath(this.settingsFiles()[0]!);

    const existing =
      (await fileOps.readJSON<Record<string, unknown>>(settingsPath)) ?? {};
    existing.permissions = permissions;
    await fileOps.writeJSON(settingsPath, existing);

    return { written: [settingsPath], report };
  }

  override getConfigPaths(): string[] {
    return [join(this.getConfigDir(), "settings.json")];
  }

  /**
   * Get configuration file paths for backup
   */
  override getMCPConfigPaths(): string[] {
    if (this.config.level === "user") {
      return [".claude.json"];
    }

    return [".mcp.json"];
  }

  /**
   * Read the MCP servers Claude Code resolves at THIS scope — the set that is
   * actually syncable here. Claude scatters servers across several files, so we
   * merge all the file sources for the scope (later = higher precedence):
   *
   * - user scope:    `~/.claude/mcp.json` → `~/.claude.json` top-level `mcpServers`
   * - project scope: `~/.claude.json` projects[dir] (local) → `.claude/settings.json`
   *                  (+ `settings.local.json`) `mcpServers` → project `.mcp.json`
   *
   * (Account-level "claude.ai" connectors are NOT in any file and are handled
   * separately as display-only — see core/mcp-discovery.ts.)
   * @since fork
   */
  override async readMCPServers(): Promise<MCPServer[]> {
    const sources: MCPServer[][] =
      this.config.level === "user"
        ? [
            await this.readGlobalExtraServers(),
            await this.readServersFromPrimary(),
          ]
        : [
            await this.readLocalScopeServers(),
            await this.readProjectSettingsServers(),
            await this.readServersFromPrimary(),
          ];

    // Later sources overwrite earlier ones by name.
    const byName = new Map<string, MCPServer>();
    for (const server of sources.flat()) byName.set(server.name, server);
    return Array.from(byName.values());
  }

  /** Read servers from the primary config file for this level. */
  private async readServersFromPrimary(): Promise<MCPServer[]> {
    const mcpJsonPath = await this.getMcpConfigPath();
    try {
      const config = await fileOps.readJSON<{
        mcpServers?: Record<string, unknown>;
      }>(mcpJsonPath);
      return this.parseServerRecord(config?.mcpServers);
    } catch (error) {
      console.warn(
        `Failed to read ${mcpJsonPath}: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
      return [];
    }
  }

  /**
   * Read local-scope servers from `~/.claude.json` under
   * `projects["<project-path>"].mcpServers`. Only meaningful at project level
   * (the key is the project's absolute path = this adapter's baseDir).
   */
  private async readLocalScopeServers(): Promise<MCPServer[]> {
    if (this.config.level !== "project") return [];

    const claudeJsonPath = join(homedir(), ".claude.json");
    try {
      const config = await fileOps.readJSON<{
        projects?: Record<string, { mcpServers?: Record<string, unknown> }>;
      }>(claudeJsonPath);

      const projectEntry = config?.projects?.[this.config.baseDir];
      return this.parseServerRecord(projectEntry?.mcpServers);
    } catch (error) {
      console.warn(
        `Failed to read local-scope MCP servers from ${claudeJsonPath}: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
      return [];
    }
  }

  /**
   * User-scope extra global file `~/.claude/mcp.json` — a separate source Claude
   * Code reads in addition to `~/.claude.json`'s top-level `mcpServers`.
   */
  private async readGlobalExtraServers(): Promise<MCPServer[]> {
    const path = join(homedir(), ".claude", "mcp.json");
    const config = await fileOps.readJSON<{
      mcpServers?: Record<string, unknown>;
    }>(path);
    return this.parseServerRecord(config?.mcpServers);
  }

  /**
   * Project-scope servers declared under `mcpServers` in `.claude/settings.json`
   * / `.claude/settings.local.json` (a real, file-based source — e.g. a project's
   * `figma` server — that lives outside `.mcp.json` and `~/.claude.json`).
   */
  private async readProjectSettingsServers(): Promise<MCPServer[]> {
    const byName = new Map<string, MCPServer>();
    for (const rel of this.settingsFiles()) {
      const data = await fileOps.readJSON<{
        mcpServers?: Record<string, unknown>;
      }>(this.resolvePath(rel));
      for (const s of this.parseServerRecord(data?.mcpServers)) {
        byName.set(s.name, s);
      }
    }
    return Array.from(byName.values());
  }

  /** Parse a Claude `mcpServers` record into normalized MCPServer[]. */
  private parseServerRecord(
    record: Record<string, unknown> | undefined,
  ): MCPServer[] {
    if (!record || typeof record !== "object") return [];

    const servers: MCPServer[] = [];
    for (const [name, serverConfig] of Object.entries(record)) {
      const rawConfig = serverConfig as Record<string, unknown>;

      // DRY: Use shared type inference
      const type = inferMCPType(rawConfig);

      // Create MCP server object (omit undefined optional fields)
      const server: MCPServer = {
        name,
        type,
        hash: "", // Will be computed
      };

      // DRY: Use shared field population. Tag origin so `extra` is only
      // re-emitted by this tool (never leaked cross-tool on write).
      populateCommonMCPFields(server, rawConfig, [], this.config.tool);

      // Handle OAuth-specific auth field
      if (rawConfig.auth && typeof rawConfig.auth === "object") {
        const rawAuth = rawConfig.auth as Record<string, unknown>;
        const auth: MCPServer["auth"] = {
          client_id: (rawAuth.client_id as string) || "",
          client_secret: (rawAuth.client_secret as string) || "",
        };
        if (Array.isArray(rawAuth.scopes)) {
          auth.scopes = rawAuth.scopes.filter(
            (s): s is string => typeof s === "string",
          );
        }
        server.auth = auth;
      }

      // Compute hash
      server.hash = hashMCPServer(server);

      servers.push(server);
    }
    return servers;
  }

  /**
   * Write MCP servers to .mcp.json
   * Claude Code format:
   * - mcpServers field
   * - stdio (no `type`) or remote (`type: "sse" | "http"` + `url`)
   * - Environment variables: ${VAR} or ${env:VAR} (preserve as-is)
   */
  override async writeMCPServers(
    servers: MCPServer[],
    options?: MCPWriteOptions,
  ): Promise<WriteResult> {
    const mcpJsonPath = await this.getMcpConfigPath();

    try {
      // Read existing config or create new one
      const existingConfig = await fileOps.readJSON<{
        mcpServers?: Record<string, unknown>;
      }>(mcpJsonPath);
      const existing = existingConfig?.mcpServers ?? {};
      const report = classifyMcpWrite(
        Object.keys(existing),
        servers.map((s) => s.name),
        options?.strategy,
      );
      // merge keeps pre-existing target-only servers; overwrite drops them.
      const config: { mcpServers: Record<string, unknown> } = {
        mcpServers: options?.strategy === "overwrite" ? {} : { ...existing },
      };

      // Add/update servers
      for (const server of servers) {
        // Start from carried-through unknown fields; known fields win.
        // Origin-gate `extra`: only re-emit it when it was captured from THIS
        // tool, so tool-specific keys never leak cross-tool.
        const serverConfig: Record<string, unknown> = {
          ...(server.extraFrom === this.config.tool
            ? (server.extra ?? {})
            : {}),
        };

        if (server.type === "stdio") {
          // Claude Code stdio servers carry no `type` field.
          if (server.command) {
            serverConfig.command = server.command;
          }
          if (server.args) {
            serverConfig.args = server.args;
          }
        } else if (server.type === "oauth") {
          // Claude Code's `.mcp.json` cannot express OAuth client credentials.
          // Write the url so the server is reachable, but warn that the `auth`
          // block is dropped rather than silently emitting a wrong `http` type.
          console.warn(
            `⚠️  Claude Code's .mcp.json cannot express OAuth client credentials for MCP server '${server.name}'; writing it as a remote server and dropping the 'auth' block.`,
          );
          serverConfig.type = "http";
          if (server.url) {
            serverConfig.url = server.url;
          }
          if (server.headers) {
            serverConfig.headers = server.headers;
          }
        } else {
          // Remote: Claude Code uses `type: "sse" | "http"` with a `url`.
          serverConfig.type = server.type === "sse" ? "sse" : "http";
          if (server.url) {
            serverConfig.url = server.url;
          }
          if (server.headers) {
            serverConfig.headers = server.headers;
          }
        }
        if (server.env) {
          // Preserve environment variables as-is (no transformation)
          serverConfig.env = server.env;
        }

        config.mcpServers[server.name] = serverConfig;
      }

      // Write config using atomic write
      await fileOps.writeJSON(mcpJsonPath, config);

      return {
        success: true,
        count: servers.length,
        ...report,
      };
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

  /**
   * Delete an MCP server from .mcp.json
   */
  override async deleteMCPServer(name: string): Promise<void> {
    const mcpJsonPath = await this.getMcpConfigPath();

    const config = await fileOps.readJSON<{
      mcpServers?: Record<string, unknown>;
    }>(mcpJsonPath);

    if (config?.mcpServers && typeof config.mcpServers === "object") {
      delete config.mcpServers[name];
      await fileOps.writeJSON(mcpJsonPath, config);
    }
  }
}
