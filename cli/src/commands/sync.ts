/**
 * acs sync command
 * Synchronize configurations across tools
 */

import { join } from "node:path";
import { cwd } from "node:process";
import chalk from "chalk";
import { Command } from "commander";
import { getAdapter, getToolConfigFiles } from "@src/adapters/registry.js";
import {
  syncExtraSurfaces,
  type SurfaceOutcome,
} from "@src/core/extra-surfaces.js";
import { applyItemFilter } from "@src/core/item-filter.js";
import {
  loadManifest,
  saveManifest,
  updateAfterCreate,
  updateAfterUpdate,
  updateAfterDelete,
} from "@src/core/manifest-manager.js";
import { syncModuleInstructions } from "@src/core/module-sync.js";
import {
  ParallelSyncOrchestrator,
  type TargetSyncConfig,
} from "@src/core/parallel-sync.js";
import { loadPlanFile, findStaleOperations } from "@src/core/plan-file.js";
import { generatePlan, validatePlan } from "@src/core/planner.js";
import {
  shouldUseSymlinks,
  setupSymlinkWithBackup,
  cleanupDirectoryBackup,
} from "@src/core/symlink-sync.js";
import type { DirectoryBackupInfo } from "@src/core/symlink-sync.js";
import { SourceData as SourceDataClass } from "@src/core/sync-executor.js";
import type {
  ConfigLevel,
  SyncMode,
  ToolName,
  AcsConfig,
  SurfaceFilter,
} from "@src/types/config.js";
import type {
  Manifest,
  ItemType,
  SkillPlacement,
} from "@src/types/manifest.js";
import type {
  MCPServer,
  Skill,
  Agent,
  Command as AcsCommand,
} from "@src/types/models.js";
import type { SyncPlan } from "@src/types/plan.js";
import { ensureConfig } from "@src/utils/config-initializer.js";
import {
  PruneModeReadError,
  FileOperationError,
  ErrorSeverity,
  SkillConflictError,
} from "@src/utils/errors.js";
import { t } from "@src/utils/i18n.js";
import {
  acquireLock,
  getSyncLockPath,
  releaseLockSync,
  LockError,
  type LockHandle,
} from "@src/utils/lockfile.js";
import {
  debug,
  debugError,
  debugObject,
  debugTiming,
} from "@src/utils/logger.js";
import { partitionValidMCPServers } from "@src/utils/mcp-schema.js";
import { SyncUI } from "@src/utils/sync-ui.js";

/**
 * Print the result of the instructions/settings (extra-surface) sync.
 * @since fork
 */
function printExtraSurfaceOutcomes(
  outcomes: SurfaceOutcome[],
  dryRun: boolean,
): void {
  if (outcomes.length === 0) return;
  console.log("");
  console.log(
    chalk.bold(dryRun ? "🔎 Extra surfaces (preview):" : "🧩 Extra surfaces:"),
  );
  for (const o of outcomes) {
    const label = `${o.surface} → ${o.tool}`;
    if (o.skipped) {
      console.log(chalk.gray(`   - ${label}: skipped (${o.skipped})`));
      continue;
    }
    if (o.conflict) {
      console.log(chalk.yellow(`   ⚠ ${label}: conflict — ${o.conflict}`));
      continue;
    }
    const wrote = o.written.length
      ? `${dryRun ? "would write" : "wrote"} ${o.written.join(", ")}`
      : "no changes";
    console.log(chalk.green(`   ✓ ${label}: ${wrote}`));
    for (const w of o.warnings) {
      console.log(chalk.yellow(`     ⚠ ${w}`));
    }
  }
}

/**
 * Source configuration data
 */
export interface SourceData {
  skills: Skill[];
  mcpServers: MCPServer[];
  agents: Agent[];
  commands: AcsCommand[];
}

/**
 * Sync operation result for a target
 */
export interface TargetSyncResult {
  success: boolean;
  created: number;
  updated: number;
  deleted: number;
  errors: string[];
}

/**
 * Sync results for all targets
 */
export type SyncResults = Partial<Record<ToolName, TargetSyncResult>>;

/**
 * Operations performed during sync
 */
export interface SyncOperations {
  created: Array<{
    type: ItemType;
    name: string;
    hash: string;
    sourceRef?: string;
  }>;
  updated: Array<{
    type: ItemType;
    name: string;
    hash: string;
    sourceRef?: string;
  }>;
  deleted: Array<{ type: ItemType; name: string }>;
}

/**
 * Read source tool configuration
 *
 * @param sourceTool - Source tool name
 * @param projectDir - Project directory
 * @returns Source data
 */
export async function readSourceConfig(
  sourceTool: ToolName,
  projectDir: string,
  level: ConfigLevel,
): Promise<SourceData> {
  const adapter = getAdapter({
    tool: sourceTool,
    baseDir: projectDir,
    level,
  });

  let skills: Skill[];
  if (adapter.discoverSkills) {
    const inventory = await adapter.discoverSkills();
    const byRef = new Map(
      inventory.candidates.map((candidate) => [candidate.ref, candidate]),
    );
    for (const conflict of inventory.conflicts) {
      const writable = conflict.candidateRefs
        .map((ref) => byRef.get(ref))
        .filter(
          (candidate): candidate is NonNullable<typeof candidate> =>
            candidate?.enabled === true && candidate.syncEligible,
        );
      if (new Set(writable.map((candidate) => candidate.hash)).size > 1) {
        throw new SkillConflictError(
          conflict.name,
          writable.map((candidate) => candidate.ref),
          "source",
        );
      }
    }
    skills = inventory.managedCandidates;
  } else {
    skills = await adapter.readSkills();
  }
  const mcpServers = await adapter.readMCPServers();
  const agents = await adapter.readAgents();
  const commands = await adapter.readCommands();

  return {
    skills,
    mcpServers,
    agents,
    commands,
  };
}

/**
 * Detect if this is the first time syncing skills
 * Checks if manifest has any skill entries
 *
 * @param manifest - Current manifest
 * @returns True if no skill entries exist in manifest
 */
export function detectFirstTimeSkillsSync(manifest: Manifest): boolean {
  // Check if any manifest items are skills
  const hasSkillEntries = Object.keys(manifest.items).some((key) => {
    const item = manifest.items[key];
    return item && item.type === "skill";
  });

  return !hasSkillEntries;
}

/**
 * Determine if we should prompt user about symlink usage
 * Only prompt on first sync when use_symlinks_for_skills is undefined
 *
 * @param config - acs configuration
 * @param manifest - Current manifest
 * @param targetTools - Target tools to sync to
 * @returns True if should prompt for symlink preference
 */
export function shouldPromptForSymlinks(
  config: AcsConfig,
  manifest: Manifest,
  targetTools: ToolName[],
): boolean {
  // Don't prompt if use_symlinks_for_skills is already set
  if (config.use_symlinks_for_skills !== undefined) {
    return false;
  }

  // Don't prompt if skills not in sync config
  if (!config.sync_config?.skills) {
    return false;
  }

  // Don't prompt if no target tools
  if (targetTools.length === 0) {
    return false;
  }

  // Only prompt on first-time skills sync
  return detectFirstTimeSkillsSync(manifest);
}

/**
 * Target configuration with capabilities
 */
interface TargetConfig {
  skills: Skill[];
  mcpServers: MCPServer[];
  agents: Agent[];
  commands: AcsCommand[];
  capabilities: import("@src/adapters/base.js").AdapterCapabilities;
}

/**
 * Read items with fallback to empty array on error
 * Single responsibility: handle one type of read operation
 * Uses unified error handling strategy
 */
async function readItemsWithFallback<T>(
  reader: () => Promise<T[]>,
  itemType: string,
  tool: ToolName,
  mode: SyncMode,
): Promise<T[]> {
  try {
    return await reader();
  } catch (error) {
    // File not found is expected on first sync - don't warn
    const isFileNotFound =
      error instanceof Error &&
      (error.message.includes("ENOENT") || error.message.includes("not found"));

    if (isFileNotFound) {
      return [];
    }

    // Convert to proper error type
    const originalError =
      error instanceof Error ? error : new Error(String(error));

    // ⚠️ CRITICAL: Non-ENOENT errors in prune mode could cause data loss!
    // If we can't read the target config (permission, corruption, etc.),
    // returning [] would make prune think "user deleted everything" → delete all
    if (mode === "prune") {
      throw new PruneModeReadError(tool, itemType, originalError);
    }

    // Safe mode: Create warning-level error and log
    const readError = new FileOperationError(
      "read",
      `${tool}/${itemType}`,
      originalError,
      ErrorSeverity.WARNING,
    );

    // Log warning with consistent format
    console.warn(`⚠️  ${readError.message}`);
    debug("Read error context:", readError.context);

    return [];
  }
}

/**
 * Read configuration from a single tool
 * Single responsibility: coordinate reading all item types for one tool
 */
async function readToolConfig(
  tool: ToolName,
  projectDir: string,
  level: ConfigLevel,
  mode: SyncMode,
): Promise<TargetConfig> {
  const adapter = getAdapter({ tool, baseDir: projectDir, level });
  const capabilities = adapter.getCapabilities();

  // Read each type in parallel if supported
  // Pass mode to enable strict error handling in prune mode
  const [skills, mcpServers, agents, commands] = await Promise.all([
    capabilities.skills
      ? readItemsWithFallback(() => adapter.readSkills(), "skills", tool, mode)
      : Promise.resolve([]),
    capabilities.mcp
      ? readItemsWithFallback(
          () => adapter.readMCPServers(),
          "MCP servers",
          tool,
          mode,
        )
      : Promise.resolve([]),
    capabilities.agents
      ? readItemsWithFallback(() => adapter.readAgents(), "agents", tool, mode)
      : Promise.resolve([]),
    capabilities.commands
      ? readItemsWithFallback(
          () => adapter.readCommands(),
          "commands",
          tool,
          mode,
        )
      : Promise.resolve([]),
  ]);

  return { skills, mcpServers, agents, commands, capabilities };
}

/**
 * Read configurations from all target tools in parallel
 *
 * @param targetTools - Target tool names
 * @param projectDir - Project directory
 * @param level - Config level
 * @returns Map of target data with capabilities
 */
async function readTargetConfigs(
  targetTools: ToolName[],
  projectDir: string,
  level: ConfigLevel,
  mode: SyncMode,
): Promise<Record<ToolName, TargetConfig>> {
  // Parallel read for performance
  const configs = await Promise.all(
    targetTools.map((tool) => readToolConfig(tool, projectDir, level, mode)),
  );

  // Convert array to record
  return Object.fromEntries(
    targetTools.map((tool, i) => [tool, configs[i]]),
  ) as Record<ToolName, TargetConfig>;
}

/**
 * Calculate sync diff for all targets
 *
 * @param sourceData - Source configuration
 * @param sourceTool - Source tool name
 * @param targetTools - Target tool names
 * @param manifest - Current manifest
 * @param mode - Sync mode
 * @param syncConfig - Sync configuration (what to sync)
 * @param projectDir - Project directory
 * @param level - Config level
 * @returns Sync plan
 */
export async function calculateSyncDiff(
  sourceData: SourceData,
  sourceTool: ToolName,
  targetTools: ToolName[],
  manifest: Manifest,
  mode: SyncMode,
  syncConfig: AcsConfig["sync_config"],
  projectDir: string,
  level: ConfigLevel,
  filters?: AcsConfig["filters"],
): Promise<SyncPlan> {
  const targetData = await readTargetConfigs(
    targetTools,
    projectDir,
    level,
    mode,
  );

  // Per-surface filter applied symmetrically to source AND target lists, so an
  // excluded item is neither created/updated nor pruned (left untouched).
  const filterTargets = <T extends { name: string }>(
    map: Record<string, T[]>,
    f?: SurfaceFilter,
  ): Record<string, T[]> =>
    Object.fromEntries(
      Object.entries(map).map(([tool, items]) => [
        tool,
        applyItemFilter(items, f),
      ]),
    );

  // Filter source data based on sync_config (only enabled surfaces) and then by
  // the declarative include/exclude filters.
  const plan = generatePlan({
    sourceSkills: syncConfig?.skills
      ? applyItemFilter(sourceData.skills, filters?.skills)
      : [],
    sourceMCPServers: syncConfig?.mcp
      ? applyItemFilter(sourceData.mcpServers, filters?.mcp)
      : [],
    sourceAgents: syncConfig?.agents
      ? applyItemFilter(sourceData.agents, filters?.agents)
      : [],
    sourceCommands: syncConfig?.commands
      ? applyItemFilter(sourceData.commands, filters?.commands)
      : [],
    targetSkills: filterTargets(
      Object.fromEntries(
        Object.entries(targetData).map(([tool, data]) => [tool, data.skills]),
      ),
      filters?.skills,
    ),
    targetMCPServers: filterTargets(
      Object.fromEntries(
        Object.entries(targetData).map(([tool, data]) => [
          tool,
          data.mcpServers,
        ]),
      ),
      filters?.mcp,
    ),
    targetAgents: filterTargets(
      Object.fromEntries(
        Object.entries(targetData).map(([tool, data]) => [tool, data.agents]),
      ),
      filters?.agents,
    ),
    targetCommands: filterTargets(
      Object.fromEntries(
        Object.entries(targetData).map(([tool, data]) => [tool, data.commands]),
      ),
      filters?.commands,
    ),
    targetCapabilities: Object.fromEntries(
      Object.entries(targetData).map(([tool, data]) => [
        tool,
        data.capabilities,
      ]),
    ),
    manifest,
    mode,
    sourceTool,
    targetTools,
  });

  for (const targetTool of targetTools) {
    const adapter = getAdapter({
      tool: targetTool,
      baseDir: projectDir,
      level,
    });
    const destinationRoot = adapter
      .getSkillRoots?.()
      .find(
        (root) =>
          root.access === "read-write" &&
          (root.syncPolicy === "destination" ||
            root.syncPolicy === "source-and-destination"),
      );
    const diff = plan.diffs[targetTool];
    if (!diff || !destinationRoot) continue;
    for (const operation of [...diff.toCreate, ...diff.toUpdate]) {
      if (operation.itemType !== "skill") continue;
      operation.destinationRootId = destinationRoot.id;
      operation.destinationPath = join(destinationRoot.path, operation.name);
      operation.scope = level;
      operation.writeMode = "copy";
    }
  }

  return plan;
}

/**
 * Get file paths that will be modified during sync
 *
 * @param tool - Tool name
 * @param baseDir - Base directory
 * @returns Array of file paths that may be modified
 */
function getTargetFilePaths(
  tool: ToolName,
  baseDir: string,
  level: ConfigLevel,
): string[] {
  // Get config files from registry (no hardcoding!)
  return getToolConfigFiles(tool, baseDir, level);
}

/**
 * Execute sync plan for all targets
 *
 * @param plan - Sync plan
 * @param sourceData - Source data
 * @param projectDir - Project directory
 * @returns Sync results
 */
export async function executeSyncPlan(
  plan: SyncPlan,
  sourceData: SourceData,
  projectDir: string,
  level: ConfigLevel,
): Promise<SyncResults> {
  // Convert source data to SourceDataClass for proper abstraction
  const sourceDataObj = new SourceDataClass(
    sourceData.skills,
    sourceData.mcpServers,
    sourceData.agents,
    sourceData.commands,
  );

  // Build a target config per diff: adapter + the files to back up.
  const targets: TargetSyncConfig[] = [];
  for (const [toolName, diff] of Object.entries(plan.diffs)) {
    if (!diff) continue;
    const tool = toolName as ToolName;
    targets.push({
      adapter: getAdapter({ tool, baseDir: projectDir, level }),
      diff,
      backupPaths: getTargetFilePaths(tool, projectDir, level),
    });
  }

  // Run all targets through the parallel orchestrator: it backs up, syncs each
  // target concurrently, rolls back ONLY the targets that fail (succeeded ones
  // are kept), and aggregates every result — so a single target's failure no
  // longer aborts the rest, and all failures are reported, not just the first.
  const orchestrator = new ParallelSyncOrchestrator(sourceDataObj);
  const parallel = await orchestrator.execute(targets);

  const results: SyncResults = {};
  for (const [tool, result] of parallel.targetResults) {
    if (!result.success) {
      debugError(`Sync to ${tool} failed`, result.errors);
    }
    results[tool as ToolName] = {
      success: result.success,
      created: result.created,
      updated: result.updated,
      deleted: result.deleted,
      errors: result.errors,
    };
  }

  return results;
}

/**
 * Update manifest after successful sync
 *
 * @param operations - Operations performed
 * @param targetTool - Target tool
 * @param projectDir - Project directory
 */
export async function updateManifestAfterSync(
  operations: SyncOperations,
  targetTool: ToolName,
  projectDir: string,
  level: ConfigLevel = "project",
  skillMode: SkillPlacement["mode"] = "copy",
): Promise<void> {
  const manifest = await loadManifest(projectDir);
  const targetAdapter = getAdapter({
    tool: targetTool,
    baseDir: projectDir,
    level,
    ...(process.env.HOME ? { homeDir: process.env.HOME } : {}),
  });
  const destinationRoot = targetAdapter
    .getSkillRoots?.()
    .find(
      (root) =>
        root.access === "read-write" &&
        (root.syncPolicy === "destination" ||
          root.syncPolicy === "source-and-destination"),
    );
  const placementFor = (
    item: SyncOperations["created"][number],
  ): SkillPlacement | undefined =>
    item.type === "skill" && destinationRoot
      ? {
          ownedByAcs: true,
          tool: targetTool,
          destinationRootId: destinationRoot.id,
          destinationPath: join(destinationRoot.path, item.name),
          scope: level,
          mode: skillMode,
          ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
        }
      : undefined;

  // Update for CREATE operations
  for (const item of operations.created) {
    updateAfterCreate(
      manifest,
      item.type,
      item.name,
      item.hash,
      targetTool,
      placementFor(item),
    );
  }

  // Update for UPDATE operations
  for (const item of operations.updated) {
    const key = `${item.type}/${item.name}`;
    const manifestItem = manifest.items[key];

    // If item doesn't exist in manifest yet (first time syncing to this target),
    // treat it as CREATE instead of UPDATE
    if (!manifestItem || !manifestItem.targets[targetTool]) {
      updateAfterCreate(
        manifest,
        item.type,
        item.name,
        item.hash,
        targetTool,
        placementFor(item),
      );
    } else {
      updateAfterUpdate(
        manifest,
        item.type,
        item.name,
        item.hash,
        targetTool,
        placementFor(item),
      );
    }
  }

  // Update for DELETE operations
  for (const item of operations.deleted) {
    updateAfterDelete(manifest, item.type, item.name, targetTool);
  }

  await saveManifest(manifest, projectDir);
}

/**
 * Setup symlinks for skills directories when enabled
 *
 * @param config - acs configuration
 * @param plan - Sync plan
 * @param projectDir - Project directory
 */
export async function syncWithSymlinks(
  config: AcsConfig,
  plan: SyncPlan,
  projectDir: string,
): Promise<void> {
  // Check if symlinks should be used
  if (!shouldUseSymlinks(config)) {
    return;
  }

  // Get source adapter to determine source skills directory
  // Config fields are guaranteed by ensureConfig validation
  const sourceAdapter = getAdapter({
    tool: config.source_tool!,
    baseDir: projectDir,
    level: config.level,
  });

  const sourceSkillsDir = join(projectDir, sourceAdapter.getSkillsDir());

  // Track backups for cleanup after successful sync
  const backups: DirectoryBackupInfo[] = [];

  try {
    // Setup symlinks for each target tool
    for (const targetTool of Object.keys(plan.diffs)) {
      const tool = targetTool as ToolName;
      const targetAdapter = getAdapter({
        tool,
        baseDir: projectDir,
        level: config.level,
      });

      const targetSkillsDir = join(projectDir, targetAdapter.getSkillsDir());

      // Setup symlink from target to source with automatic rollback on error
      const backup = await setupSymlinkWithBackup(
        sourceSkillsDir,
        targetSkillsDir,
      );
      backups.push(backup);
    }

    // All symlinks created successfully - cleanup backups
    for (const backup of backups) {
      await cleanupDirectoryBackup(backup);
    }
  } catch (error) {
    // Error occurred - rollback already happened in setupSymlinkWithBackup
    // Just cleanup any successful backups and re-throw
    for (const backup of backups) {
      await cleanupDirectoryBackup(backup);
    }
    throw error;
  }
}

/**
 * Prompt user for symlink usage preference
 * Shows information about symlinks and asks user to choose
 * Updates config file with user's choice
 *
 * @param config - Current config
 * @param projectDir - Project directory
 */
/**
 * Prompt for symlink usage (simplified - delegates to UI service)
 * Updates config with user's choice and saves
 */
async function promptForSymlinkUsage(
  config: AcsConfig,
  projectDir: string,
): Promise<void> {
  const useSymlinks = await SyncUI.promptForSymlinkUsage(config);

  // Update config with user's choice
  config.use_symlinks_for_skills = useSymlinks;

  // Save config back to file
  const { saveConfig } = await import("@src/core/config-manager.js");
  await saveConfig(config, config.level, projectDir);
}

/**
 * Sync context containing all necessary data for sync operation
 */
interface SyncContext {
  projectDir: string;
  mode: SyncMode;
  config: AcsConfig;
  sourceData: SourceData;
  manifest: Manifest;
}

/**
 * Validated sync plan with user interaction results
 */
interface ValidatedPlan {
  plan: SyncPlan;
  hasOperations: boolean;
  shouldExecute: boolean;
}

/**
 * Phase 1: Prepare sync context
 * - Load configuration
 * - Read source data
 * - Load manifest
 * - Handle symlink prompts
 *
 * Single Responsibility: Context initialization
 */
async function prepareSyncContext(options: {
  user?: boolean;
  prune?: boolean;
}): Promise<SyncContext> {
  const projectDir = options.user ? process.env.HOME || cwd() : cwd();
  const mode: SyncMode = options.prune ? "prune" : "safe";

  debug("Sync command started", { projectDir, mode, options });

  // Load configuration (with auto-init if needed)
  const spinner = SyncUI.showLoadingConfig();
  const config = await ensureConfig(projectDir, options.user || false, {
    spinner,
    requireFields: ["source_tool", "target_tools", "sync_config"],
  });
  debugObject("Loaded config", config);
  SyncUI.configLoaded(spinner);

  // Read source configuration
  const readSpinner = SyncUI.showReadingSource(config.source_tool!);
  const sourceData = await readSourceConfig(
    config.source_tool!,
    projectDir,
    config.level,
  );
  SyncUI.readComplete(readSpinner, {
    skills: sourceData.skills.length,
    mcp: sourceData.mcpServers.length,
    agents: sourceData.agents.length,
    commands: sourceData.commands.length,
  });

  // Load manifest
  const manifest = await loadManifest(projectDir);

  // Check if we should prompt for symlink usage (only on first skills sync)
  // Config fields are guaranteed by ensureConfig validation
  if (shouldPromptForSymlinks(config, manifest, config.target_tools!)) {
    await promptForSymlinkUsage(config, projectDir);
  }

  return { projectDir, mode, config, sourceData, manifest };
}

/**
 * Phase 2: Build and validate sync plan
 * - Calculate diff
 * - Display plan
 * - Validate plan
 * - Check for operations
 *
 * Single Responsibility: Plan generation and validation
 */
async function buildAndValidatePlan(
  context: SyncContext,
): Promise<ValidatedPlan> {
  const { config, sourceData, manifest, mode, projectDir } = context;

  // Debug: Show manifest state before calculating diff
  debug("Manifest items count:", Object.keys(manifest.items).length);
  if (Object.keys(manifest.items).length > 0) {
    debug(
      "Sample manifest items:",
      Object.keys(manifest.items).slice(0, 5).join(", "),
    );
  }

  const planSpinner = SyncUI.showCalculating();
  const plan = await calculateSyncDiff(
    sourceData,
    config.source_tool!,
    config.target_tools!,
    manifest,
    mode,
    config.sync_config!,
    projectDir,
    config.level,
    config.filters,
  );
  SyncUI.planGenerated(planSpinner);

  // Display plan
  SyncUI.displayPlan(plan);

  // Validate plan
  const validation = validatePlan(plan);
  if (!validation.valid) {
    SyncUI.displayValidationErrors(validation);
  }

  SyncUI.displayValidationWarnings(validation);

  // Check if there are any operations
  const hasOperations = Object.values(plan.diffs).some(
    (diff) =>
      diff &&
      (diff.toCreate.length > 0 ||
        diff.toUpdate.length > 0 ||
        diff.toDelete.length > 0),
  );

  return {
    plan,
    hasOperations,
    shouldExecute: true, // Will be determined in next phase
  };
}

/**
 * Phase 3: Confirm execution with user
 * - Check for operations
 * - Handle dry-run
 * - Prompt for confirmation
 *
 * Single Responsibility: User interaction and confirmation
 */
async function confirmExecution(
  validatedPlan: ValidatedPlan,
  context: SyncContext,
  options: { dryRun?: boolean; yes?: boolean },
): Promise<boolean> {
  // No operations - nothing to do
  if (!validatedPlan.hasOperations) {
    SyncUI.showNoChanges();
    return false;
  }

  // Dry run - skip execution
  if (options.dryRun) {
    SyncUI.showDryRun();
    return false;
  }

  // Prompt for confirmation (skip if --yes flag is provided)
  if (!options.yes) {
    const isDestructive = context.mode === "prune";
    const confirm = await SyncUI.confirmSync(isDestructive);

    if (!confirm) {
      SyncUI.showCancelled();
      return false;
    }
  }

  return true;
}

/**
 * Phase 4: Execute sync with symlinks
 * - Setup symlinks if enabled
 * - Execute sync plan
 *
 * Single Responsibility: Sync execution
 */
async function executeSyncWithSymlinks(
  plan: SyncPlan,
  context: SyncContext,
): Promise<SyncResults> {
  const { config, sourceData, projectDir } = context;

  // Setup symlinks if enabled
  if (shouldUseSymlinks(config)) {
    const symlinkSpinner = SyncUI.showSettingUpSymlinks();
    try {
      await syncWithSymlinks(config, plan, projectDir);
      SyncUI.symlinksConfigured(symlinkSpinner);
    } catch (error) {
      SyncUI.symlinksFailed(symlinkSpinner);
      throw error;
    }
  }

  // Execute sync
  const execSpinner = SyncUI.showSyncing();
  const results = await executeSyncPlan(
    plan,
    sourceData,
    projectDir,
    config.level,
  );
  SyncUI.syncCompleted(execSpinner);

  return results;
}

/**
 * Phase 5: Finalize sync results
 * - Update manifest
 * - Display summary
 * - Handle errors
 *
 * Single Responsibility: Post-sync finalization
 */
async function finalizeSyncResults(
  results: SyncResults,
  plan: SyncPlan,
  context: SyncContext,
): Promise<boolean> {
  const { sourceData, projectDir } = context;

  // The executor schema-validates MCP servers and silently skips malformed ones
  // rather than writing broken entries. The manifest is a best-effort record of
  // what was actually written, so it must not claim an invalid (skipped) server
  // was created/updated. Only MCP names that pass validation are recorded; all
  // other item types pass through unchanged.
  const validMcpNames = new Set(
    partitionValidMCPServers(sourceData.mcpServers).valid.map((s) => s.name),
  );
  const wasWritten = (op: { itemType: ItemType; name: string }): boolean =>
    op.itemType !== "mcp" || validMcpNames.has(op.name);

  // Update manifest for each successful target
  for (const [toolName, result] of Object.entries(results)) {
    if (!result || !result.success) continue;

    const tool = toolName as ToolName;
    const diff = plan.diffs[tool];
    if (!diff) continue;

    // Use SourceData class method instead of inline if-else chain (DRY principle)
    const sourceDataObj = new SourceDataClass(
      sourceData.skills,
      sourceData.mcpServers,
      sourceData.agents,
      sourceData.commands,
    );

    const operations: SyncOperations = {
      created: diff.toCreate.filter(wasWritten).map((op) => ({
        type: op.itemType,
        name: op.name,
        hash: sourceDataObj.getHash(op.itemType, op.name),
        ...(op.sourceRef ? { sourceRef: op.sourceRef } : {}),
      })),
      updated: diff.toUpdate.filter(wasWritten).map((op) => ({
        type: op.itemType,
        name: op.name,
        hash: sourceDataObj.getHash(op.itemType, op.name),
        ...(op.sourceRef ? { sourceRef: op.sourceRef } : {}),
      })),
      deleted: diff.toDelete.map((op) => ({
        type: op.itemType,
        name: op.name,
      })),
    };

    await updateManifestAfterSync(
      operations,
      tool,
      projectDir,
      context.config.level,
      context.config.use_symlinks_for_skills ? "symlink" : "copy",
    );
  }

  // Display summary
  SyncUI.displaySyncSummary(results);

  // Check if all succeeded
  const allSuccess = Object.values(results).every((r) => r?.success);

  if (!allSuccess) {
    debugObject("Sync results with errors", results);
  }

  return allSuccess;
}

/**
 * Run sync command
 * Refactored to follow Single Responsibility Principle
 * Each phase is handled by a dedicated function
 *
 * @param options - Command options
 */
export async function syncCommand(options: {
  dryRun?: boolean;
  prune?: boolean;
  user?: boolean;
  yes?: boolean;
  force?: boolean;
  planFile?: string;
}): Promise<void> {
  const endTiming = debugTiming("sync command");
  const projectDir = options.user ? process.env.HOME || cwd() : cwd();

  // Serialize writing runs per project so a git-hook-triggered sync and a
  // manual one can't interleave and corrupt the manifest. Dry-runs are
  // read-only, so they skip the lock.
  let lock: LockHandle | undefined;
  // Detaches the process-level cleanup handlers; no-op until the lock is held.
  let detachLockCleanup: () => void = () => {};
  if (!options.dryRun) {
    try {
      lock = await acquireLock(getSyncLockPath(projectDir));
      detachLockCleanup = registerLockCleanup(lock.path);
    } catch (error) {
      endTiming();
      SyncUI.showError(
        error instanceof LockError
          ? error.message
          : `${t("common.error")}: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exit(1);
    }
  }

  let exitCode = 0;
  try {
    // Phase 1: Prepare sync context (config, source data, manifest)
    const context = await prepareSyncContext(options);

    // Phase 2: Build the plan — either compute a fresh one, or replay a saved
    // plan exactly (--plan-file), refusing if the source drifted since capture.
    let validatedPlan: ValidatedPlan;
    if (options.planFile) {
      const loaded = await loadPlanFile(options.planFile);
      const stale = findStaleOperations(loaded, context.sourceData);
      if (stale.length > 0 && !options.force) {
        const items = stale.map((s) => `${s.itemType}/${s.name}`).join(", ");
        throw new Error(
          `Plan is stale — these source items changed since it was captured: ${items}. ` +
            "Regenerate it with `acs plan --json`, or pass --force to apply it anyway.",
        );
      }
      if (stale.length > 0) {
        console.warn(
          chalk.yellow(
            `⚠️  --force: applying a stale plan (${stale.length} item(s) changed since capture)`,
          ),
        );
      }
      const hasOperations = Object.values(loaded.diffs).some(
        (diff) =>
          diff &&
          (diff.toCreate.length > 0 ||
            diff.toUpdate.length > 0 ||
            diff.toDelete.length > 0),
      );
      SyncUI.displayPlan(loaded);
      validatedPlan = { plan: loaded, hasOperations, shouldExecute: true };
    } else {
      validatedPlan = await buildAndValidatePlan(context);
    }

    // Phase 3: Confirm execution with user
    const shouldExecute = await confirmExecution(
      validatedPlan,
      context,
      options,
    );

    const extrasEnabled = Boolean(
      context.config.sync_config?.instructions ||
      context.config.sync_config?.settings,
    );
    // confirmExecution returns false for three reasons; only treat it as a
    // user cancellation when there WERE operations and this isn't a dry run.
    const userCancelled =
      validatedPlan.hasOperations && !shouldExecute && !options.dryRun;

    let allSuccess = true;

    // Phase 4 + 5: Execute the collection sync (skills/mcp/agents/commands).
    if (shouldExecute) {
      const results = await executeSyncWithSymlinks(
        validatedPlan.plan,
        context,
      );
      allSuccess = await finalizeSyncResults(
        results,
        validatedPlan.plan,
        context,
      );
    }

    // Phase 6: Extra surfaces (instructions + settings). These run even when
    // there were no collection operations, but never when the user cancelled.
    if (extrasEnabled && !userCancelled) {
      const outcomes = await syncExtraSurfaces({
        sourceTool: context.config.source_tool!,
        targetTools: context.config.target_tools!,
        projectDir: context.projectDir,
        level: context.config.level,
        syncConfig: context.config.sync_config!,
        dryRun: options.dryRun ?? false,
        // Manifest is the 3-way BASE for instruction/settings conflict
        // detection; --force overrides a refusal to overwrite a diverged target.
        manifest: context.manifest,
        ...(options.force ? { force: true } : {}),
      });
      printExtraSurfaceOutcomes(outcomes, options.dryRun ?? false);
    }

    // Phase 6b: Monorepo modules — replicate instructions into each module dir.
    if (
      !userCancelled &&
      context.config.modules?.length &&
      context.config.sync_config?.instructions
    ) {
      const moduleOutcomes = await syncModuleInstructions({
        sourceTool: context.config.source_tool!,
        targetTools: context.config.target_tools!,
        projectDir: context.projectDir,
        level: context.config.level,
        modules: context.config.modules,
        dryRun: options.dryRun ?? false,
      });
      if (moduleOutcomes.length > 0) {
        printExtraSurfaceOutcomes(moduleOutcomes, options.dryRun ?? false);
      }
    }

    if (!allSuccess) {
      exitCode = 1;
    }
  } catch (error) {
    debugError("Sync command failed", error);
    if (error instanceof Error) {
      SyncUI.showError(`${t("common.error")}: ${error.message}`);
    }
    exitCode = 1;
  } finally {
    // Detach the exit/signal safety net first so a normal release doesn't race
    // a redundant sync removal, then release asynchronously as usual.
    detachLockCleanup();
    if (lock) await lock.release();
    endTiming();
  }

  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

/**
 * Register synchronous cleanup so the sync lock is never leaked when the
 * process exits abnormally.
 *
 * The normal happy path releases the lock in `syncCommand`'s `finally`, but two
 * paths bypass it: helpers like `ensureConfig`/`displayValidationErrors` can
 * call `process.exit()` directly, and a Ctrl-C (SIGINT) during the confirm
 * prompt terminates the process before the `finally` runs. `process.on("exit")`
 * can only do synchronous work, so we drop the lock with the synchronous
 * `releaseLockSync`. SIGINT/SIGTERM are not fatal by default once a listener is
 * attached, so we remove the lock and then exit with the conventional
 * 128+signal code.
 *
 * @returns a detach function that removes the handlers; safe to call once on
 *   the normal path. `releaseLockSync` is idempotent, so a double removal (e.g.
 *   detach racing a signal) is harmless.
 */
function registerLockCleanup(lockPath: string): () => void {
  const onExit = (): void => {
    releaseLockSync(lockPath);
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    releaseLockSync(lockPath);
    // 128 + signal number is the conventional exit code for signal death.
    process.exit(signal === "SIGTERM" ? 143 : 130);
  };

  process.once("exit", onExit);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  return () => {
    process.removeListener("exit", onExit);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };
}

export function createSyncCommand(): Command {
  const command = new Command("sync");

  command
    .description(t("commands.sync.description"))
    .option("--dry-run", t("commands.sync.dryRunOption"))
    .option("--prune", t("commands.sync.pruneOption"))
    .option("--user", t("commands.sync.userLevelOption"))
    .option("-y, --yes", t("commands.sync.yesOption"))
    .option(
      "--force",
      "Overwrite instruction/settings targets that were modified since the last sync (skips conflict detection); also applies a stale --plan-file",
    )
    .option(
      "--plan-file <path>",
      "Apply a plan previously exported with `acs plan --json` instead of recomputing the diff",
    )
    .action(async (options) => {
      await syncCommand(options);
    });

  return command;
}
