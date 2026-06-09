/**
 * Data model type definitions for acs
 * Defines Skills, Agents, and MCP Server structures
 */

import type { ToolName } from "@src/types/config.js";

/**
 * Base interface for content-based configuration items
 * DRY: Shared structure for Skill, Agent, and Command
 */
export interface BaseItem {
  /** Item name (directory or file name) */
  name: string;
  /** Short description (optional, from frontmatter) */
  description?: string;
  /** Main content from markdown file */
  content: string;
  /** Frontmatter metadata */
  metadata?: Record<string, unknown>;
  /** Support files (relative path -> content) */
  supportFiles?: Record<string, string>;
  /** SHA256 hash of content + metadata */
  hash: string;
}

/**
 * Skill configuration
 * Represents a reusable instruction template
 * Type alias to BaseItem - add specific fields here when needed
 */
export type Skill = BaseItem;

/**
 * Agent configuration
 * Represents a custom AI agent with specific behaviors and instructions
 * Type alias to BaseItem - add specific fields here when needed
 */
export type Agent = BaseItem;

/**
 * Command configuration
 * Represents a reusable command/script
 * Type alias to BaseItem - add specific fields here when needed
 */
export type Command = BaseItem;

/**
 * Instruction / memory file (CLAUDE.md, AGENTS.md, etc.)
 * A single per-scope markdown file rather than a named collection.
 * @since fork
 */
export interface InstructionFile {
  /** Markdown body (frontmatter, if any, kept inline in content) */
  content: string;
  /** SHA256 hash of content */
  hash: string;
}

/**
 * MCP server transport type
 * - stdio: Standard I/O communication
 * - http: HTTP/HTTPS streamable remote server
 * - sse: Server-Sent-Events remote server (distinct from http; some tools —
 *   VS Code, Gemini, Claude Code — treat it as its own transport)
 * - oauth: OAuth-authenticated remote server
 */
export type MCPType = "stdio" | "http" | "sse" | "oauth";

/**
 * OAuth configuration for OAuth MCP servers
 */
export interface MCPOAuth {
  /** OAuth client ID */
  client_id: string;
  /** OAuth client secret */
  client_secret: string;
  /** Optional OAuth scopes */
  scopes?: string[];
  /** Optional OAuth token endpoint */
  token_endpoint?: string;
}

/**
 * MCP Server configuration
 * Normalized representation across all tools
 */
export interface MCPServer {
  /** Server name/identifier */
  name: string;
  /** Transport type */
  type: MCPType;

  // Stdio-specific fields
  /** Command to execute (stdio only) */
  command?: string;
  /** Command arguments (stdio only) */
  args?: string[];

  // HTTP/OAuth-specific fields
  /** Server URL (http/oauth only) */
  url?: string;
  /** HTTP headers (http/oauth only) */
  headers?: Record<string, string>;

  // OAuth-specific fields
  /** OAuth configuration (oauth only) */
  auth?: MCPOAuth;

  // Common fields
  /** Environment variables (all types) */
  env?: Record<string, string>;

  /**
   * Unknown / tool-specific fields carried through verbatim so a normalize →
   * compile round-trip is lossless (e.g. `trust`, `timeout`, `disabled`).
   * Excludes the fields acs maps itself; emitted on write with known fields
   * taking precedence. @since fork
   */
  extra?: Record<string, unknown>;

  /**
   * The tool `extra` was captured from. Origin metadata — NOT a config field,
   * never emitted into any written config and never hashed. Used to gate write:
   * `extra` is only re-emitted by the adapter whose tool matches `extraFrom`, so
   * tool-specific keys (e.g. Gemini's `trust`/`includeTools`) survive a same-tool
   * round-trip but never leak into a different tool's config (e.g. Codex). When
   * `extra` is empty/absent, `extraFrom` is left unset. @since fork
   */
  extraFrom?: ToolName;

  /** SHA256 hash of server configuration */
  hash: string;
}
