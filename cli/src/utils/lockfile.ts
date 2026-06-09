/**
 * Project-scoped advisory lock for sync runs.
 *
 * acs writes real config files AND a shared manifest. Two runs at once — a
 * git-hook-triggered `acs sync --yes` racing a manual run, say — can interleave
 * writes and leave the manifest inconsistent, with no detection. This lock
 * serializes manifest-mutating runs per project.
 *
 * The lock is a single file created with the exclusive `wx` flag (atomic
 * create-or-fail). A held lock is treated as stale — and stolen — when the
 * owning process is gone (same-host PID liveness check) or the lock is older
 * than `staleMs`, so a crashed run never wedges the project permanently.
 */

import { open, readFile, rm, mkdir } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { getProjectCacheDir } from "@src/core/manifest-manager.js";

/** Default staleness window: a held lock older than this is reclaimable. */
export const DEFAULT_STALE_MS = 5 * 60_000;

/** Thrown when a live lock is held by another run. */
export class LockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockError";
  }
}

export interface LockHandle {
  /** Absolute path of the lock file. */
  path: string;
  /** Remove the lock (best-effort; safe to call more than once). */
  release: () => Promise<void>;
}

interface LockData {
  pid: number;
  host: string;
  startedAt: number;
}

/** Lock file co-located with the project's manifest. */
export function getSyncLockPath(projectDir?: string): string {
  return join(getProjectCacheDir(projectDir), "sync.lock");
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    // Signal 0 performs error checking without sending a signal.
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but is owned by another user.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStale(data: LockData, staleMs: number): boolean {
  // Same machine and the owner is gone → definitely stale.
  if (data.host === hostname() && !isProcessAlive(data.pid)) return true;
  // Otherwise fall back to age (covers cross-host / unknown-liveness cases).
  return Date.now() - data.startedAt > staleMs;
}

async function readLock(lockPath: string): Promise<LockData | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf-8")) as LockData;
    if (
      typeof parsed.startedAt === "number" &&
      typeof parsed.pid === "number"
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Acquire the lock at `lockPath`, stealing it if the current holder is stale.
 * @throws {LockError} when a live lock is held by another run.
 */
export async function acquireLock(
  lockPath: string,
  opts: { staleMs?: number } = {},
): Promise<LockHandle> {
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  await mkdir(dirname(lockPath), { recursive: true });

  // At most two passes: try to create, steal one stale lock, try once more.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(lockPath, "wx");
      const data: LockData = {
        pid: process.pid,
        host: hostname(),
        startedAt: Date.now(),
      };
      await handle.writeFile(JSON.stringify(data));
      await handle.close();
      return { path: lockPath, release: () => releaseLock(lockPath) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;

      const existing = await readLock(lockPath);
      if (existing && !isStale(existing, staleMs)) {
        const held = new Date(existing.startedAt).toISOString();
        throw new LockError(
          `Another acs sync is running (pid ${existing.pid} on ${existing.host}, since ${held}). ` +
            `If that is wrong, delete the lock file: ${lockPath}`,
        );
      }
      // Stale or unreadable → reclaim and retry.
      await rm(lockPath, { force: true });
    }
  }

  throw new LockError(`Could not acquire sync lock at ${lockPath}`);
}

/** Remove the lock file (best-effort). */
export async function releaseLock(lockPath: string): Promise<void> {
  await rm(lockPath, { force: true });
}
