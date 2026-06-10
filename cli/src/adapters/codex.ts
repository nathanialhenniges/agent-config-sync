/**
 * Codex adapter (target tool)
 * Writes skills and MCP servers to Codex configuration
 * This adapter supports both read and write operations
 */

import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { BridgeResult } from "@src/core/instruction-bridge.js";
import {
  codexToNormalized,
  normalizedToCodex,
  type CodexSettings,
  type MappingReport,
  type NormalizedSettings,
} from "@src/core/settings-mapper.js";
import { discoverSkillInventory } from "@src/core/skill-discovery.js";
import type { MCPServer, Agent, Command } from "@src/types/models.js";
import type { SkillInventory, SkillRoot } from "@src/types/skills.js";
import { atomicWrite } from "@src/utils/atomic-write.js";
import { NotSupportError } from "@src/utils/errors.js";
import * as fileOps from "@src/utils/file-ops.js";
import { hashMCPServer } from "@src/utils/hash.js";
import {
  classifyMcpWrite,
  type MCPWriteOptions,
} from "@src/utils/mcp-merge.js";
import { inferMCPType } from "@src/utils/mcp-utils.js";
import type { WriteResult } from "./base.js";
import { BaseAdapter } from "./base.js";

/**
 * Codex adapter
 * Reads/writes to .codex/ (project) or ~/.codex/ (user)
 * MCP servers in config.toml, skills in directories
 */
export class CodexAdapter extends BaseAdapter {
  // Static metadata (for registry without instantiation)
  static readonly TOOL_NAME = "codex";
  static readonly DISPLAY_NAME = "Codex";

  override readonly toolName = CodexAdapter.TOOL_NAME;
  override readonly displayName = CodexAdapter.DISPLAY_NAME;

  override getCapabilities() {
    return {
      skills: true,
      mcp: true,
      agents: false, // Codex doesn't support agents
      commands: false, // Codex doesn't support commands
      instructions: true,
      settings: true,
    };
  }

  override getConfigDir(): string {
    return ".codex";
  }

  override getSkillsDir(): string {
    return join(".agents", "skills");
  }

  override getDetectionPaths(): string[] {
    return [this.getConfigDir(), join(".agents", "skills")];
  }

  override getSkillRoots(): SkillRoot[] {
    if (this.config.level === "user") {
      return [
        {
          id: "codex:user:shared",
          tool: "codex",
          path: join(this.config.baseDir, ".agents", "skills"),
          scope: "user",
          kind: "shared",
          access: "read-write",
          syncPolicy: "source-and-destination",
          priority: 300,
        },
        {
          id: "codex:user:legacy",
          tool: "codex",
          path: join(this.config.baseDir, ".codex", "skills"),
          scope: "user",
          kind: "legacy",
          access: "read-write",
          syncPolicy: "source",
          priority: 200,
          deprecated: true,
        },
        {
          id: "codex:system:bundled",
          tool: "codex",
          path: join(this.config.baseDir, ".codex", "skills", ".system"),
          scope: "system",
          kind: "system",
          access: "read-only",
          syncPolicy: "inventory-only",
          priority: 1000,
        },
      ];
    }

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

    const repositoryDirectories: string[] = [baseDir];
    if (repositoryRoot) {
      cursor = baseDir;
      while (cursor !== repositoryRoot) {
        cursor = dirname(cursor);
        repositoryDirectories.push(cursor);
      }
    }

    const sharedRoots = repositoryDirectories.map(
      (directory, index): SkillRoot => ({
        id: `codex:project:shared:${index}`,
        tool: "codex",
        path: join(directory, ".agents", "skills"),
        scope: "project",
        kind: "shared",
        access: "read-write",
        syncPolicy: "source-and-destination",
        priority: 500 - index,
      }),
    );
    const homeDir = this.config.homeDir ?? process.env.HOME;
    const inheritedRoots: SkillRoot[] = homeDir
      ? [
          {
            id: "codex:user:shared",
            tool: "codex",
            path: join(homeDir, ".agents", "skills"),
            scope: "user",
            kind: "shared",
            access: "read-only",
            syncPolicy: "inventory-only",
            priority: 300,
          },
          {
            id: "codex:user:legacy",
            tool: "codex",
            path: join(homeDir, ".codex", "skills"),
            scope: "user",
            kind: "legacy",
            access: "read-only",
            syncPolicy: "inventory-only",
            priority: 200,
            deprecated: true,
          },
          {
            id: "codex:system:bundled",
            tool: "codex",
            path: join(homeDir, ".codex", "skills", ".system"),
            scope: "system",
            kind: "system",
            access: "read-only",
            syncPolicy: "inventory-only",
            priority: 100,
          },
        ]
      : [];

    return [
      ...sharedRoots,
      {
        id: "codex:project:legacy",
        tool: "codex",
        path: join(this.config.baseDir, ".codex", "skills"),
        scope: "project",
        kind: "legacy",
        access: "read-write",
        syncPolicy: "source",
        priority: 200,
        deprecated: true,
      },
      ...inheritedRoots,
      {
        id: "codex:administrator",
        tool: "codex",
        path: "/etc/codex/skills",
        scope: "administrator",
        kind: "system",
        access: "read-only",
        syncPolicy: "inventory-only",
        priority: 50,
      },
    ];
  }

  override async discoverSkills(): Promise<SkillInventory> {
    const config = await fileOps.readTOML<{
      skills?: { config?: Array<{ path?: string; enabled?: boolean }> };
    }>(join(this.config.baseDir, ".codex", "config.toml"));
    const disabledPaths = (
      Array.isArray(config?.skills?.config) ? config.skills.config : []
    ).filter(
      (entry): entry is { path: string; enabled?: boolean } =>
        typeof entry.path === "string" && entry.enabled === false,
    );
    const disabledSkillFiles: string[] = [];
    for (const entry of disabledPaths) {
      const expanded =
        entry.path === "~" || entry.path.startsWith("~/")
          ? join(
              this.config.homeDir ?? process.env.HOME ?? "",
              entry.path.slice(2),
            )
          : entry.path;
      try {
        disabledSkillFiles.push(await realpath(expanded));
      } catch {
        disabledSkillFiles.push(resolve(expanded));
      }
    }

    return discoverSkillInventory(this.getSkillRoots(), {
      disabledSkillFiles,
    });
  }

  /**
   * Codex reads AGENTS.md (project root) or ~/.codex/AGENTS.md (user) natively.
   * AGENTS.md is the canonical single source of truth in the bridge.
   * @since fork
   */
  override getInstructionPaths(): string[] {
    return this.config.level === "user"
      ? [join(this.getConfigDir(), "AGENTS.md")]
      : ["AGENTS.md"];
  }

  private instructionPath(): string {
    return this.resolvePath(this.getInstructionPaths()[0]!);
  }

  /** Read AGENTS.md content (Codex's native instruction file). @since fork */
  async readInstructions(): Promise<string | null> {
    try {
      return await readFile(this.instructionPath(), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /**
   * Write AGENTS.md. Codex reads AGENTS.md natively and ignores CLAUDE.md, so
   * (unlike Claude) no `@import` bridge file is created. @since fork
   */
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
    await fileOps.ensureDir(this.pathResolver.configDirAbsolute());
    await atomicWrite(canonicalPath, desired);
    return {
      canonicalPath,
      written: [canonicalPath],
      unchanged: [],
      warnings: [],
      strategy: "import",
    };
  }

  /** Read config.toml settings as the tool-neutral normalized form. @since fork */
  async readNormalizedSettings(): Promise<{
    settings: NormalizedSettings;
    report: MappingReport;
  }> {
    const configPath = await this.getMcpConfigPath();
    const config =
      (await fileOps.readTOML<CodexSettings>(configPath)) ??
      ({} as CodexSettings);
    return codexToNormalized(config);
  }

  /**
   * Write normalized settings into config.toml, MERGING the managed keys
   * (approval_policy, sandbox_mode, [tools].web_search, per-MCP-tool
   * approval_mode) while preserving everything else (model, personality,
   * [projects.*], existing [mcp_servers.*] connection config). @since fork
   */
  async writeNormalizedSettings(ns: NormalizedSettings): Promise<{
    written: string[];
    report: MappingReport;
  }> {
    const { config: managed, report } = normalizedToCodex(ns);
    const configPath = await this.getMcpConfigPath();

    const existing =
      (await fileOps.readTOML<Record<string, unknown>>(configPath)) ?? {};

    if (managed.approval_policy !== undefined)
      existing.approval_policy = managed.approval_policy;
    if (managed.sandbox_mode !== undefined)
      existing.sandbox_mode = managed.sandbox_mode;
    if (managed.tools?.web_search !== undefined) {
      const tools = (existing.tools as Record<string, unknown>) ?? {};
      tools.web_search = managed.tools.web_search;
      existing.tools = tools;
    }

    // Merge per-MCP-tool approval_mode without dropping connection config.
    if (managed.mcp_servers) {
      const servers =
        (existing.mcp_servers as Record<
          string,
          { tools?: Record<string, unknown> }
        >) ?? {};
      for (const [srv, srvCfg] of Object.entries(managed.mcp_servers)) {
        const target = servers[srv] ?? {};
        const tools = (target.tools as Record<string, unknown>) ?? {};
        for (const [tool, toolCfg] of Object.entries(srvCfg.tools ?? {})) {
          tools[tool] = { ...(tools[tool] as object), ...toolCfg };
        }
        target.tools = tools;
        servers[srv] = target;
      }
      existing.mcp_servers = servers;
    }

    await fileOps.ensureDir(this.pathResolver.configDirAbsolute());
    await fileOps.writeTOML(configPath, existing);
    return { written: [configPath], report };
  }

  override getConfigPaths(): string[] {
    return [join(this.getConfigDir(), "config.toml")];
  }

  override getMCPConfigPaths(): string[] {
    return [join(this.getConfigDir(), "config.toml")];
  }

  /**
   * Read all MCP servers from config.toml
   * Format: [mcp_servers.<name>]
   */
  override async readMCPServers(): Promise<MCPServer[]> {
    const mcpConfigPath = await this.getMcpConfigPath();

    const config =
      await fileOps.readTOML<Record<string, unknown>>(mcpConfigPath);

    if (!config?.mcp_servers || typeof config.mcp_servers !== "object") {
      return [];
    }

    try {
      const servers: MCPServer[] = [];
      const mcpServers = config.mcp_servers as Record<string, unknown>;

      for (const [name, serverConfig] of Object.entries(mcpServers)) {
        const rawConfig = serverConfig as Record<string, unknown>;

        // Honor an explicit `type` consistently via inferMCPType rather than a
        // hand-rolled url-presence check. NOTE: Codex has no native sse/oauth
        // transport — a remote server is stored as a plain `url` (http-
        // equivalent). An authored `type = "sse"` therefore normalizes to sse
        // here but is written back as a bare `url` (see writeMCPServers), which
        // is an inherent limitation of Codex's config.toml format.
        const server: MCPServer = {
          name,
          type: inferMCPType(rawConfig),
          hash: "",
        };

        if (rawConfig.command) {
          server.command = rawConfig.command as string;
        }
        if (rawConfig.args) {
          server.args = rawConfig.args as string[];
        }

        if (rawConfig.url) {
          server.url = rawConfig.url as string;
        }

        const env: Record<string, string> = {};
        if (Array.isArray(rawConfig.env_vars)) {
          for (const entry of rawConfig.env_vars) {
            if (typeof entry === "string") {
              env[entry] = "${" + entry + "}";
            }
          }
        }
        if (rawConfig.env && typeof rawConfig.env === "object") {
          for (const [key, value] of Object.entries(rawConfig.env)) {
            if (typeof value === "string") {
              env[key] = value;
            }
          }
        }
        if (Object.keys(env).length > 0) {
          server.env = env;
        }

        const headers: Record<string, string> = {};
        if (
          rawConfig.http_headers &&
          typeof rawConfig.http_headers === "object"
        ) {
          for (const [key, value] of Object.entries(
            rawConfig.http_headers as Record<string, unknown>,
          )) {
            if (typeof value === "string") {
              headers[key] = value;
            }
          }
        }
        if (
          rawConfig.env_http_headers &&
          typeof rawConfig.env_http_headers === "object"
        ) {
          for (const [key, value] of Object.entries(
            rawConfig.env_http_headers as Record<string, unknown>,
          )) {
            if (typeof value === "string") {
              headers[key] = "${" + value + "}";
            }
          }
        }
        if (typeof rawConfig.bearer_token_env_var === "string") {
          headers.Authorization =
            "Bearer ${" + rawConfig.bearer_token_env_var + "}";
        }
        if (Object.keys(headers).length > 0) {
          server.headers = headers;
        }

        // Carry through any unknown / tool-specific keys verbatim. `type` is
        // reserved (consumed by inferMCPType above) so an explicit transport is
        // never double-captured into `extra` and re-emitted inconsistently.
        const reserved = new Set([
          "type",
          "command",
          "args",
          "url",
          "env",
          "env_vars",
          "http_headers",
          "env_http_headers",
          "bearer_token_env_var",
        ]);
        const extra: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(rawConfig)) {
          if (!reserved.has(key)) extra[key] = value;
        }
        if (Object.keys(extra).length > 0) {
          server.extra = extra;
          // Tag origin so `extra` is only re-emitted by Codex itself.
          server.extraFrom = this.config.tool;
        }

        server.hash = hashMCPServer(server);
        servers.push(server);
      }

      return servers;
    } catch (error) {
      // Invalid TOML
      console.warn(
        `Failed to read config.toml: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
      return [];
    }
  }

  /**
   * Write MCP servers to config.toml
   */
  override async writeMCPServers(
    servers: MCPServer[],
    options?: MCPWriteOptions,
  ): Promise<WriteResult> {
    const mcpConfigPath = await this.getMcpConfigPath();

    try {
      // Ensure .codex directory exists
      await fileOps.ensureDir(this.pathResolver.configDirAbsolute());

      // Read existing config or create new one
      const existingMCPConfig =
        await fileOps.readTOML<Record<string, unknown>>(mcpConfigPath);
      const config: Record<string, unknown> = existingMCPConfig || {};

      // Ensure mcp_servers section exists
      if (!config.mcp_servers || typeof config.mcp_servers !== "object") {
        config.mcp_servers = {};
      }

      const mcpServers = config.mcp_servers as Record<string, unknown>;

      const report = classifyMcpWrite(
        Object.keys(mcpServers),
        servers.map((s) => s.name),
        options?.strategy,
      );
      // overwrite drops pre-existing target-only servers (keeps other config
      // sections like [tools]); merge keeps them.
      if (options?.strategy === "overwrite") {
        for (const name of Object.keys(mcpServers)) delete mcpServers[name];
      }

      // Add/update each server
      for (const server of servers) {
        // Start from carried-through unknown fields; known fields win.
        // Origin-gate `extra`: only re-emit it when it was captured from THIS
        // tool, so tool-specific keys (e.g. another tool's `trust`) never leak
        // into config.toml.
        const serverConfig: Record<string, unknown> = {
          ...(server.extraFrom === this.config.tool
            ? (server.extra ?? {})
            : {}),
        };

        if (server.command) {
          serverConfig.command = server.command;
        }
        if (server.args) {
          serverConfig.args = server.args;
        }
        if (server.url) {
          serverConfig.url = server.url;
        }

        if (server.env) {
          const envVars = new Set<string>();
          const envTable: Record<string, string> = {};

          for (const [key, value] of Object.entries(server.env)) {
            const envVar = this.extractEnvVarName(value);
            if (envVar) {
              envVars.add(envVar);
            } else {
              envTable[key] = value;
            }
          }

          if (envVars.size > 0) {
            serverConfig.env_vars = Array.from(envVars);
          }
          if (Object.keys(envTable).length > 0) {
            serverConfig.env = envTable;
          }
        }

        if (server.headers) {
          const httpHeaders: Record<string, string> = {};
          const envHttpHeaders: Record<string, string> = {};
          let bearerTokenEnvVar: string | undefined;

          for (const [key, value] of Object.entries(server.headers)) {
            const bearerEnvVar = this.extractBearerTokenEnvVar(value);
            if (key.toLowerCase() === "authorization" && bearerEnvVar) {
              bearerTokenEnvVar = bearerEnvVar;
              continue;
            }

            const envVar = this.extractEnvVarName(value);
            if (envVar) {
              envHttpHeaders[key] = envVar;
            } else {
              httpHeaders[key] = value;
            }
          }

          if (bearerTokenEnvVar) {
            serverConfig.bearer_token_env_var = bearerTokenEnvVar;
          }
          if (Object.keys(httpHeaders).length > 0) {
            serverConfig.http_headers = httpHeaders;
          }
          if (Object.keys(envHttpHeaders).length > 0) {
            serverConfig.env_http_headers = envHttpHeaders;
          }
        }

        mcpServers[server.name] = serverConfig;
      }

      // Write MCP config back as TOML
      await fileOps.writeTOML(mcpConfigPath, config);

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
   * Delete an MCP server from config.toml
   */
  override async deleteMCPServer(name: string): Promise<void> {
    const mcpConfigPath = await this.getMcpConfigPath();

    const config =
      await fileOps.readTOML<Record<string, unknown>>(mcpConfigPath);

    if (config?.mcp_servers && typeof config.mcp_servers === "object") {
      const mcpServers = config.mcp_servers as Record<string, unknown>;

      if (mcpServers[name] !== undefined) {
        delete mcpServers[name];
        await fileOps.writeTOML(mcpConfigPath, config);
      }
    }
  }

  /**
   * Read all agents from .codex/agents/
   */
  override async readAgents(): Promise<Agent[]> {
    return [];
  }

  /**
   * Write agents to .codex/agents/
   */
  override async writeAgents(agents: Agent[]): Promise<WriteResult> {
    void agents;
    const error = new NotSupportError(this.toolName, "agents");
    return {
      success: false,
      count: 0,
      error: error.message,
    };
  }

  /**
   * Delete an agent from .codex/agents/
   */
  override async deleteAgent(name: string): Promise<void> {
    void name;
    throw new NotSupportError(this.toolName, "agents");
  }

  /**
   * Read all commands from .codex/commands/
   */
  override async readCommands(): Promise<Command[]> {
    return [];
  }

  /**
   * Write commands to .codex/commands/
   */
  override async writeCommands(commands: Command[]): Promise<WriteResult> {
    void commands;
    const error = new NotSupportError(this.toolName, "commands");
    return {
      success: false,
      count: 0,
      error: error.message,
    };
  }

  /**
   * Delete a command from .codex/commands/
   */
  override async deleteCommand(name: string): Promise<void> {
    void name;
    throw new NotSupportError(this.toolName, "commands");
  }

  private extractEnvVarName(value: string): string | null {
    const envMatch =
      value.match(/^\$\{env:([A-Z0-9_]+)\}$/) ||
      value.match(/^\$\{([A-Z0-9_]+)\}$/);
    return envMatch?.[1] ?? null;
  }

  private extractBearerTokenEnvVar(value: string): string | null {
    const bearerMatch =
      value.match(/^Bearer\s+\$\{env:([A-Z0-9_]+)\}$/) ||
      value.match(/^Bearer\s+\$\{([A-Z0-9_]+)\}$/);
    return bearerMatch?.[1] ?? null;
  }
}
