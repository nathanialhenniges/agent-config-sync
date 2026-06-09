/**
 * Configuration type definitions for acs
 * Defines the structure of .acs.json
 */

import { z } from "zod";

/**
 * Sync mode
 * - safe: Only create/update, never delete
 * - prune: Strict mirror, delete items not in source
 */
export type SyncMode = "safe" | "prune";

/**
 * Supported AI coding tools
 * These are the core adapters included with acs.
 * Third-party adapters can register dynamically via registerAdapter()
 *
 * Note: This list must be kept in sync with registered core adapters.
 * Consider using getAvailableTools() at runtime for dynamic discovery.
 */
export type ToolName =
  | "claude-code"
  | "cursor"
  | "opencode"
  | "codex"
  | "gemini"
  | "vscode"
  | "github-copilot";

/**
 * Configuration level
 * - project: Project-specific config (.acs.json)
 * - user: Global user config (~/.acs.json)
 */
export type ConfigLevel = "project" | "user";

/**
 * Sync configuration - what to synchronize
 */
export interface SyncConfig {
  /** Synchronize skills */
  skills: boolean;
  /** Synchronize MCP servers */
  mcp: boolean;
  /** Synchronize agents (optional, v1.1+) */
  agents?: boolean;
  /** Synchronize commands (optional, v1.1+) */
  commands?: boolean;
  /** Synchronize the instruction/memory file (CLAUDE.md <-> AGENTS.md). @since fork */
  instructions?: boolean;
  /** Synchronize settings/permissions. @since fork */
  settings?: boolean;
}

/**
 * Main acs configuration
 * Stored in .acs.json (project) or ~/.acs.json (user)
 */
export interface AcsConfig {
  /** JSON schema URL (optional) */
  $schema?: string;
  /** Config version */
  version: string;
  /** Configuration level */
  level: ConfigLevel;
  /** Source tool to read configuration from (optional for user-level language-only config) */
  source_tool?: ToolName;
  /** Target tools to sync configuration to (optional for user-level language-only config) */
  target_tools?: ToolName[];
  /** What to synchronize (optional for user-level language-only config) */
  sync_config?: SyncConfig;
  /** Last successful sync timestamp (ISO 8601) */
  last_sync?: string;
  /**
   * Use symlinks for skills instead of copying files
   * When enabled, target skills directories will be symlinked to source_tool's directory
   * Saves disk space and keeps single source of truth
   * @since v1.2
   */
  use_symlinks_for_skills?: boolean;
  /**
   * Monorepo module globs (relative to the project root). When set, the
   * instruction file is also replicated into each matched module directory,
   * so every package in a monorepo gets the AI instructions.
   * Supports literal dirs and a trailing `/*` (immediate subdirectories),
   * e.g. ["packages/*", "apps/*"].
   * @since v1.2
   */
  modules?: string[];
  /**
   * Optional per-surface include/exclude name globs (`*` / `?` wildcards).
   * When `include` is set, only matching items sync; items matching `exclude`
   * are neither synced nor pruned. Applied on every entry point (plan/sync/
   * status). @since v1.2
   */
  filters?: {
    skills?: SurfaceFilter;
    mcp?: SurfaceFilter;
    agents?: SurfaceFilter;
    commands?: SurfaceFilter;
  };
}

/** Per-surface include/exclude globs (matched against item names). */
export interface SurfaceFilter {
  include?: string[];
  exclude?: string[];
}

/**
 * Zod schemas for runtime validation
 */

// Sync config schema
const SyncConfigSchema = z
  .object({
    skills: z.boolean(),
    mcp: z.boolean(),
    agents: z.boolean().optional(),
    commands: z.boolean().optional(),
    instructions: z.boolean().optional(),
    settings: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.skills ||
      data.mcp ||
      data.agents ||
      data.commands ||
      data.instructions ||
      data.settings,
    {
      message: "At least one sync type must be enabled",
    },
  );

// Per-surface include/exclude filter schema
const SurfaceFilterSchema = z
  .object({
    include: z.array(z.string()).optional(),
    exclude: z.array(z.string()).optional(),
  })
  .optional();

// Base config fields (common to all configs)
const BaseConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.string().min(1, "version is required"),
  last_sync: z.string().optional(),
  use_symlinks_for_skills: z.boolean().optional(),
  // acs is English-only. The `language` field is no longer used, but legacy
  // configs (e.g. ~/.acs.json with `language: "zh"`) must still load without
  // throwing, so it is accepted and ignored.
  language: z.unknown().optional(),
  modules: z.array(z.string()).optional(),
  filters: z
    .object({
      skills: SurfaceFilterSchema,
      mcp: SurfaceFilterSchema,
      agents: SurfaceFilterSchema,
      commands: SurfaceFilterSchema,
    })
    .optional(),
});

/**
 * Create tool name schema with dynamic validation
 * This function must be called with available tools from registry
 */
export function createToolNameSchema(validTools: string[]) {
  return z.enum(validTools as [string, ...string[]]);
}

/**
 * Create project-level config schema
 * Requires source_tool, target_tools, and sync_config
 */
export function createProjectConfigSchema(validTools: string[]) {
  const ToolNameSchema = createToolNameSchema(validTools);

  return BaseConfigSchema.extend({
    level: z.literal("project"),
    source_tool: ToolNameSchema,
    target_tools: z
      .array(ToolNameSchema)
      .min(1, "target_tools cannot be empty"),
    sync_config: SyncConfigSchema,
  }).refine((data) => !data.target_tools.includes(data.source_tool), {
    message:
      "source_tool cannot be included in target_tools (would create a loop)",
    path: ["target_tools"],
  });
}

/**
 * Create user-level config schema
 * Can be either a full config or a minimal config (no source/target/sync yet)
 */
export function createUserConfigSchema(validTools: string[]) {
  const ToolNameSchema = createToolNameSchema(validTools);

  // Base user config (level + common fields)
  const UserBaseSchema = BaseConfigSchema.extend({
    level: z.literal("user"),
  });

  // Full user config - has source_tool, target_tools, sync_config
  const FullUserConfigSchema = UserBaseSchema.extend({
    source_tool: ToolNameSchema,
    target_tools: z
      .array(ToolNameSchema)
      .min(1, "target_tools cannot be empty"),
    sync_config: SyncConfigSchema,
  });

  // Minimal user config - no source/target/sync yet.
  // Common fields (including the now-ignored legacy `language`) are allowed via
  // BaseConfigSchema. Not strict, so legacy fields load without throwing.
  const MinimalUserConfigSchema = UserBaseSchema;

  // User config can be either full or minimal
  return z.union([FullUserConfigSchema, MinimalUserConfigSchema]);
}

/**
 * Create complete config schema
 * Uses union to support both project-level and user-level configs
 */
export function createAcsConfigSchema(validTools: string[]) {
  return z.union([
    createProjectConfigSchema(validTools),
    createUserConfigSchema(validTools),
  ]);
}
