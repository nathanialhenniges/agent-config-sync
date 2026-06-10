/**
 * Manifest type definitions for acs
 * Tracks sync status and hashes for all items
 * Stored in ~/.acs/cache/<project-hash>/manifest.json
 */

import type { ConfigLevel, ToolName } from "./config.js";

/**
 * Type of configuration item
 */
export type ItemType = "skill" | "mcp" | "agent" | "command";

/** Exact ACS-owned placement of a skill in a target tool. */
export interface SkillPlacement {
  ownedByAcs: true;
  tool: ToolName;
  destinationRootId: string;
  destinationPath: string;
  scope: ConfigLevel;
  mode: "copy" | "symlink";
  sourceRef?: string;
}

/**
 * Sync status for a specific target tool
 */
export interface TargetStatus {
  /** Whether the item was successfully synced */
  synced: boolean;
  /** Hash of the synced content */
  hash: string;
  /** Last sync timestamp (ISO 8601) */
  last_synced: string;
  /** Error message if sync failed */
  error?: string;
  /** Exact destination owned by ACS. Present for v2 skill records. */
  placement?: SkillPlacement;
}

/**
 * Manifest item tracking a single skill, agent, or MCP server
 */
export interface ManifestItem {
  /** Item type */
  type: ItemType;
  /** Item name */
  name: string;
  /** Current hash from source */
  hash: string;
  /** Last time this item was synced */
  last_synced: string;
  /** Sync status for each target tool */
  targets: Partial<Record<ToolName, TargetStatus>>;
}

/**
 * Sync manifest
 * Records the sync state of all configuration items
 * Used for fast diff calculation
 */
export interface Manifest {
  /** Manifest format version */
  version: string;
  /** Last successful sync timestamp (ISO 8601) */
  last_synced: string;
  /** All tracked items, keyed by "type/name" */
  items: Record<string, ManifestItem>;
}
