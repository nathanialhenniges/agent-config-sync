/**
 * Project-scoped advisory lock for sync runs.
 *
 * acs writes real config files AND a shared manifest. Two runs at once — a
 * git-hook-triggered `acs sync --yes` racing a manual run, say — can interleave
 * writes and leave the manifest inconsistent, with no detection. This lock
 * serializes manifest-mutating runs per project.
 *
 * The lock is a single file created with the exclusive `wx` flag (atomic
 * create-or-fail). A held lock is treated as stale — and stolen — based on the
 * owner's liveness when we can check it: for a same-host lock, staleness
 * depends ONLY on whether the owning PID is alive (so a long-running same-host
 * sync is never stolen out from under itself, regardless of age). For a
 * cross-host lock (or one whose liveness we can't verify) we fall back to age,
 * reclaiming it once it is older than `staleMs`, so a crashed run never wedges
 * the project permanently.
 */

import { rmSync } from "node:fs";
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
  // Same machine: liveness is authoritative. A live owner is NEVER stale, no
  // matter how old the lock is (a long sync mustn't be stolen mid-run); a dead
  // owner is always stale regardless of age.
  if (data.host === hostname()) return !isProcessAlive(data.pid);
  // Cross-host / unknown-liveness: fall back to age. `startedAt` is validated
  // in readLock (finite, non-negative, not in the future), so a bogus timestamp
  // can't make a lock look perpetually fresh — such locks read as unreadable
  // and are reclaimed.
  return Date.now() - data.startedAt > staleMs;
}

async function readLock(lockPath: string): Promise<LockData | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf-8")) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;

    const { pid, host, startedAt } = parsed as Record<string, unknown>;

    // Reject garbage fields: an invalid lock is treated as unreadable, and an
    // unreadable lock is reclaimable.
    if (typeof pid !== "number" || !Number.isFinite(pid)) return null;
    if (typeof host !== "string" || host.trim() === "") return null;
    if (
      typeof startedAt !== "number" ||
      !Number.isFinite(startedAt) ||
      startedAt < 0
    ) {
      return null;
    }
    // A startedAt in the future is impossible for an honest lock (clock skew or
    // tampering). Treating it as garbage makes the lock reclaimable rather than
    // letting a negative "age" make it look fresh forever and wedge the project.
    if (startedAt > Date.now()) return null;

    return { pid, host, startedAt };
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

  // A few bounded passes. Each pass tries to create the lock; on EEXIST it
  // either throws (the holder is genuinely live) or reclaims a stale/unreadable
  // lock and retries. The retry loop also absorbs the TOCTOU race where two
  // stale-stealers both rm and one loses the create — that loser simply retries
  // and, if the winner now holds a live lock, throws cleanly instead of
  // spuriously surfacing EEXIST.
  const MAX_ATTEMPTS = 5;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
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
      // Only a genuinely-held, non-stale lock is fatal; throw promptly.
      if (existing && !isStale(existing, staleMs)) {
        const held = new Date(existing.startedAt).toISOString();
        throw new LockError(
          `Another acs sync is running (pid ${existing.pid} on ${existing.host}, since ${held}). ` +
            `If that is wrong, delete the lock file: ${lockPath}`,
        );
      }
      // Stale or unreadable → reclaim and retry. If a racer recreated the file
      // between our read and rm, the next pass re-evaluates it.
      await rm(lockPath, { force: true });
      // Tiny bounded backoff to let a racing winner's create settle, so we
      // observe a live lock (and throw) rather than thrash.
      if (attempt < MAX_ATTEMPTS - 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
  }

  throw new LockError(`Could not acquire sync lock at ${lockPath}`);
}

/** Remove the lock file (best-effort). */
export async function releaseLock(lockPath: string): Promise<void> {
  await rm(lockPath, { force: true });
}

/**
 * Synchronously remove the lock file (best-effort, idempotent).
 *
 * Async cleanup can't run in `process.on("exit")` handlers, and SIGINT/SIGTERM
 * may fire while the async `finally` is still pending. This synchronous variant
 * lets exit/signal handlers drop the lock reliably so a Ctrl-C or a helper that
 * calls `process.exit()` doesn't leak the lock until PID-stale recovery. The
 * `force: true` flag makes it safe to call when the file is already gone.
 */
export function releaseLockSync(lockPath: string): void {
  rmSync(lockPath, { force: true });
}
