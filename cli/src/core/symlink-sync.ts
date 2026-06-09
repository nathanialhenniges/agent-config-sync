/**
 * Symlink Sync Handler
 * Manages symlink-based synchronization for skills directories
 *
 * Design Principles:
 * - Single Responsibility: Handles only symlink setup for skills
 * - High Cohesion: All symlink sync logic in one place
 * - Low Coupling: Minimal dependencies, uses utility functions
 */

import {
  stat,
  lstat,
  unlink,
  rmdir,
  readdir,
  mkdir,
  copyFile,
  access,
} from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import type { AcsConfig } from "@src/types/config.js";
import {
  isSymlink,
  createSymlink,
  resolveSymlink,
  removeSymlink,
} from "@src/utils/file-ops.js";

/**
 * Validation result for symlink setup.
 *
 * `errors` are blocking problems (the symlink should NOT be created).
 * `warnings` are non-blocking health concerns surfaced to the user (e.g. by
 * `acs doctor`) so that a working-but-fragile setup doesn't fail silently.
 */
export interface SymlinkValidationResult {
  valid: boolean;
  errors: string[];
  /**
   * Non-blocking health warnings. Always present (possibly empty) so callers
   * can iterate without guarding. Additive: pre-existing callers that only
   * read `valid`/`errors` keep working unchanged.
   */
  warnings: string[];
}

/**
 * Injectable probes for symlink health detection. Each defaults to a real
 * implementation; tests override them so detection is deterministic and does
 * not depend on the host's git state or symlink permissions (mock-fs replaces
 * the filesystem but not child_process / real symlink syscalls).
 */
export interface SymlinkHealthProbes {
  /**
   * True if `path` is git-ignored or otherwise not tracked by git. When git is
   * unavailable the default returns false (no warning) so non-git projects are
   * not flagged.
   */
  isGitIgnored?: (path: string) => Promise<boolean>;
  /**
   * True if the platform/location can create symlinks. The default attempts a
   * throwaway symlink near `linkLocation`; on EPERM/ENOSYS it returns false.
   */
  canSymlink?: (linkLocation: string) => Promise<boolean>;
  /**
   * True if `source` and `linkLocation` live on different devices/volumes. The
   * default compares `fs.stat().dev` of the two paths.
   */
  isCrossDevice?: (source: string, linkLocation: string) => Promise<boolean>;
}

/**
 * Backup information for a directory
 */
export interface DirectoryBackupInfo {
  /** Original directory path */
  originalPath: string;
  /** Backup directory path (empty if directory didn't exist) */
  backupPath: string;
  /** Whether the directory existed before backup */
  existed: boolean;
  /** Timestamp when backup was created */
  timestamp: string;
}

/**
 * Check if symlinks should be used based on configuration
 *
 * @param config - acs configuration
 * @returns True if symlinks should be used
 */
export function shouldUseSymlinks(config: AcsConfig): boolean {
  return config.use_symlinks_for_skills === true;
}

/**
 * Validate symlink setup before creating
 * Checks for circular symlinks and validates source exists
 *
 * @param sourcePath - Source skills directory path
 * @param targetPath - Target skills directory path
 * @returns Validation result
 */
export async function validateSymlinkSetup(
  sourcePath: string,
  targetPath: string,
  probes: SymlinkHealthProbes = {},
): Promise<SymlinkValidationResult> {
  const errors: string[] = [];

  // Check if source exists
  try {
    await stat(sourcePath);
  } catch {
    errors.push("Source skills directory does not exist");
    return { valid: false, errors, warnings: [] };
  }

  // Check if target is already a symlink
  const targetIsSymlink = await isSymlink(targetPath);
  if (targetIsSymlink) {
    try {
      const resolved = await resolveSymlink(targetPath);

      // Check for circular symlinks
      const sourceIsSymlink = await isSymlink(sourcePath);
      if (sourceIsSymlink) {
        const sourceResolved = await resolveSymlink(sourcePath);
        if (sourceResolved === targetPath || resolved === sourcePath) {
          errors.push(
            `Circular symlink detected: ${sourcePath} <-> ${targetPath}`,
          );
          return { valid: false, errors, warnings: [] };
        }
      }
    } catch {
      // Broken symlink - will be replaced
    }
  }

  // Valid setup: gather non-blocking health warnings.
  const warnings = await collectSymlinkWarnings(sourcePath, targetPath, probes);
  return { valid: true, errors, warnings };
}

/**
 * Collect non-blocking symlink health warnings for a valid setup:
 *  - source skills dir git-ignored/untracked (teammates would get no skills)
 *  - target on a different device/volume than the link location
 *  - no symlink capability on this platform (recommend copy fallback)
 *
 * Each probe is best-effort; failures never throw out of here.
 */
async function collectSymlinkWarnings(
  sourcePath: string,
  targetPath: string,
  probes: SymlinkHealthProbes,
): Promise<string[]> {
  const warnings: string[] = [];

  const isGitIgnored = probes.isGitIgnored ?? defaultIsGitIgnored;
  const canSymlink = probes.canSymlink ?? defaultCanSymlink;
  const isCrossDevice = probes.isCrossDevice ?? defaultIsCrossDevice;
  const targetParent = dirname(targetPath);

  // 1. Git-ignored / untracked source dir -> teammates silently get no skills.
  try {
    if (await isGitIgnored(sourcePath)) {
      warnings.push(
        `skills source '${sourcePath}' is git-ignored/untracked — teammates who clone this repo will get no skills`,
      );
    }
  } catch {
    // git unavailable or errored -> no warning
  }

  // 2. Cross-device: a symlink that crosses volumes is fragile.
  try {
    if (await isCrossDevice(sourcePath, targetParent)) {
      warnings.push(
        `skills source '${sourcePath}' is on a different device/volume than '${targetParent}' — symlinks across volumes can be unreliable`,
      );
    }
  } catch {
    // stat failed -> no warning
  }

  // 3. No symlink capability on this platform -> recommend copy fallback.
  try {
    if (!(await canSymlink(targetParent))) {
      warnings.push(
        "this platform does not support creating symlinks — disable symlink mode and use copy fallback (set use_symlinks_for_skills: false)",
      );
    }
  } catch {
    // probe failed -> no warning
  }

  return warnings;
}

/**
 * Default git-ignore probe. Returns true when git reports the path as
 * ignored OR untracked. When git is unavailable / not a repo, returns false.
 */
async function defaultIsGitIgnored(path: string): Promise<boolean> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const dir = dirname(path);

  // `git check-ignore` exits 0 (ignored) / 1 (not ignored) / 128 (no repo).
  try {
    await run("git", ["check-ignore", "-q", path], { cwd: dir });
    return true; // exit 0 => ignored
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 1) {
      // Not ignored — fall through to the untracked check.
    } else {
      // 128 (not a repo) or git missing — can't tell, don't warn.
      return false;
    }
  }

  // Untracked: `git ls-files` returns nothing for an untracked path.
  try {
    const { stdout } = await run("git", ["ls-files", "--", path], { cwd: dir });
    return stdout.trim().length === 0;
  } catch {
    return false;
  }
}

/**
 * Default cross-device probe. Compares `fs.stat().dev` of the source against
 * the link's parent directory. Returns false when either stat is unavailable.
 */
async function defaultIsCrossDevice(
  source: string,
  linkLocation: string,
): Promise<boolean> {
  const [sourceStat, parentStat] = await Promise.all([
    stat(source),
    stat(linkLocation),
  ]);
  if (!sourceStat || !parentStat) {
    return false;
  }
  return sourceStat.dev !== parentStat.dev;
}

/**
 * Default symlink-capability probe. Attempts a throwaway symlink in the link's
 * parent directory. Returns false on EPERM/ENOSYS (platform can't symlink).
 */
async function defaultCanSymlink(linkLocation: string): Promise<boolean> {
  const { symlink, unlink } = await import("node:fs/promises");
  const probePath = join(
    linkLocation,
    `.acs-symlink-probe-${process.pid}-${Date.now()}`,
  );
  try {
    await symlink(linkLocation, probePath);
    await unlink(probePath);
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "EPERM" || code === "ENOSYS") {
      return false;
    }
    // Any other failure (e.g. parent dir missing) is not a capability signal.
    return true;
  }
}

/**
 * Setup symlink from target to source for skills directory
 * Removes existing target directory if it exists
 *
 * @param sourcePath - Source skills directory path (e.g., .claude/skills)
 * @param targetPath - Target skills directory path (e.g., .cursor/skills)
 * @throws Error if validation fails or symlink creation fails
 */
export async function setupSymlinkForSkills(
  sourcePath: string,
  targetPath: string,
): Promise<void> {
  // Validate setup
  const validation = await validateSymlinkSetup(sourcePath, targetPath);
  if (!validation.valid) {
    throw new Error(`Invalid symlink setup: ${validation.errors.join(", ")}`);
  }

  // Check if target is already a symlink to source
  const targetIsSymlink = await isSymlink(targetPath);
  if (targetIsSymlink) {
    try {
      const resolved = await resolveSymlink(targetPath);
      if (resolved === sourcePath) {
        // Already points to correct source, nothing to do
        return;
      }
    } catch {
      // Broken symlink, will be replaced
    }
  }

  // Remove existing target directory/symlink if it exists
  try {
    await lstat(targetPath); // Check if path exists

    // Check if target is a symlink
    if (await isSymlink(targetPath)) {
      await removeSymlink(targetPath);
    } else {
      // Regular directory - need to remove recursively
      await removeDirectoryRecursive(targetPath);
    }
  } catch (error) {
    // Path doesn't exist (ENOENT) - that's fine
    if (error instanceof Error && "code" in error && error.code !== "ENOENT") {
      // Path exists but can't remove it
      throw error;
    }
  }

  // Create symlink
  await createSymlink(targetPath, sourcePath);
}

/**
 * Create a backup of a directory before modification
 * Recursively copies all files and subdirectories
 *
 * @param dirPath - Path to directory to backup
 * @returns Backup information
 */
export async function createDirectoryBackup(
  dirPath: string,
): Promise<DirectoryBackupInfo> {
  const timestamp = new Date().toISOString();

  // Check if directory exists
  let existed = true;
  try {
    await access(dirPath);
  } catch {
    existed = false;
  }

  // If directory doesn't exist, nothing to backup
  if (!existed) {
    return {
      originalPath: dirPath,
      backupPath: "",
      existed: false,
      timestamp,
    };
  }

  // Create backup directory in parent directory
  const parentDir = dirname(dirPath);
  const dirName = basename(dirPath);
  const backupDirName = `.acs-backup-${Date.now()}-${dirName}`;
  const backupPath = join(parentDir, backupDirName);

  // Copy directory recursively
  await copyDirectoryRecursive(dirPath, backupPath);

  return {
    originalPath: dirPath,
    backupPath,
    existed: true,
    timestamp,
  };
}

/**
 * Restore a directory from backup
 * Deletes current directory and restores from backup
 *
 * @param backup - Backup information
 */
export async function restoreDirectoryBackup(
  backup: DirectoryBackupInfo,
): Promise<void> {
  if (!backup.existed) {
    // Directory didn't exist originally - delete it if it exists now
    try {
      await removeDirectoryRecursive(backup.originalPath);
    } catch {
      // Ignore errors - directory might already be deleted
    }
    return;
  }

  // Directory existed - restore from backup
  if (!backup.backupPath) {
    // No backup path means nothing to restore
    return;
  }

  try {
    // Check if backup still exists
    await access(backup.backupPath);

    // Remove current directory if it exists
    try {
      await removeDirectoryRecursive(backup.originalPath);
    } catch {
      // Ignore errors - directory might not exist
    }

    // Restore from backup
    await copyDirectoryRecursive(backup.backupPath, backup.originalPath);
  } catch {
    // Ignore errors - backup might have been cleaned up
  }
}

/**
 * Clean up backup directory after successful operation
 *
 * @param backup - Backup information
 */
export async function cleanupDirectoryBackup(
  backup: DirectoryBackupInfo,
): Promise<void> {
  if (!backup.backupPath) {
    // No backup directory to clean up
    return;
  }

  try {
    await removeDirectoryRecursive(backup.backupPath);
  } catch {
    // Ignore errors - backup might already be deleted
  }
}

/**
 * Setup symlink from target to source with automatic backup and rollback
 * Creates backup before deletion, restores on error
 *
 * @param sourcePath - Source skills directory path (e.g., .claude/skills)
 * @param targetPath - Target skills directory path (e.g., .cursor/skills)
 * @returns Backup information (caller should cleanup on success)
 * @throws Error if validation fails or symlink creation fails
 */
export async function setupSymlinkWithBackup(
  sourcePath: string,
  targetPath: string,
): Promise<DirectoryBackupInfo> {
  // Validate setup
  const validation = await validateSymlinkSetup(sourcePath, targetPath);
  if (!validation.valid) {
    throw new Error(`Invalid symlink setup: ${validation.errors.join(", ")}`);
  }

  // Create backup before any modifications
  const backup = await createDirectoryBackup(targetPath);

  try {
    // Check if target is already a symlink to source
    const targetIsSymlink = await isSymlink(targetPath);
    if (targetIsSymlink) {
      try {
        const resolved = await resolveSymlink(targetPath);
        if (resolved === sourcePath) {
          // Already points to correct source, nothing to do
          // No need to restore since nothing was changed
          return backup;
        }
      } catch {
        // Broken symlink, will be replaced
      }
    }

    // Remove existing target directory/symlink if it exists
    try {
      await lstat(targetPath); // Check if path exists

      // Check if target is a symlink
      if (await isSymlink(targetPath)) {
        await removeSymlink(targetPath);
      } else {
        // Regular directory - need to remove recursively
        await removeDirectoryRecursive(targetPath);
      }
    } catch (error) {
      // Path doesn't exist (ENOENT) - that's fine
      if (
        error instanceof Error &&
        "code" in error &&
        error.code !== "ENOENT"
      ) {
        // Path exists but can't remove it - rollback
        await restoreDirectoryBackup(backup);
        throw error;
      }
    }

    // Create symlink
    try {
      await createSymlink(targetPath, sourcePath);
    } catch (error) {
      // Symlink creation failed - rollback
      await restoreDirectoryBackup(backup);
      throw error;
    }

    return backup;
  } catch (error) {
    // Any error during setup - ensure rollback happened
    await restoreDirectoryBackup(backup);
    throw error;
  }
}

/**
 * Copy directory recursively
 * Helper function for backup/restore operations
 *
 * @param srcPath - Source directory path
 * @param destPath - Destination directory path
 */
async function copyDirectoryRecursive(
  srcPath: string,
  destPath: string,
): Promise<void> {
  // Create destination directory
  await mkdir(destPath, { recursive: true });

  // Read source directory
  const entries = await readdir(srcPath);

  // Copy all entries
  for (const entry of entries) {
    const srcEntryPath = join(srcPath, entry);
    const destEntryPath = join(destPath, entry);
    const entryStat = await lstat(srcEntryPath);

    if (entryStat.isDirectory()) {
      // Recursively copy subdirectory
      await copyDirectoryRecursive(srcEntryPath, destEntryPath);
    } else {
      // Copy file
      await copyFile(srcEntryPath, destEntryPath);
    }
  }
}

/**
 * Remove directory recursively
 * Workaround for mock-fs issues with rm({ recursive: true })
 *
 * @param dirPath - Directory path to remove
 */
async function removeDirectoryRecursive(dirPath: string): Promise<void> {
  try {
    const entries = await readdir(dirPath);

    // Remove all entries first
    for (const entry of entries) {
      const entryPath = join(dirPath, entry);
      const entryStat = await lstat(entryPath);

      if (entryStat.isDirectory()) {
        await removeDirectoryRecursive(entryPath);
      } else {
        await unlink(entryPath);
      }
    }

    // Remove the directory itself
    await rmdir(dirPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      // Already removed or doesn't exist
      return;
    }
    throw error;
  }
}
