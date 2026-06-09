import {
  mkdtemp,
  rm,
  writeFile,
  readFile,
  mkdir,
  access,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  acquireLock,
  releaseLock,
  releaseLockSync,
  LockError,
} from "@src/utils/lockfile.js";

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe("lockfile", () => {
  let dir: string;
  let lockPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "acs-lock-"));
    lockPath = join(dir, "sync.lock");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("acquires a lock and writes owner metadata", async () => {
    const handle = await acquireLock(lockPath);
    expect(handle.path).toBe(lockPath);
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.pid).toBe(process.pid);
    expect(data.host).toBe(hostname());
    expect(typeof data.startedAt).toBe("number");
    await handle.release();
  });

  it("refuses a second acquire while a live lock is held", async () => {
    const first = await acquireLock(lockPath);
    await expect(acquireLock(lockPath)).rejects.toBeInstanceOf(LockError);
    await first.release();
  });

  it("re-acquires after release", async () => {
    const first = await acquireLock(lockPath);
    await first.release();
    const second = await acquireLock(lockPath);
    expect(second.path).toBe(lockPath);
    await second.release();
  });

  it("steals a lock whose owner process is dead (same host)", async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(
      lockPath,
      // PID 0x7fffffff is effectively never a live process.
      JSON.stringify({
        pid: 2147483647,
        host: hostname(),
        startedAt: Date.now(),
      }),
    );
    const handle = await acquireLock(lockPath);
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.pid).toBe(process.pid); // we now own it
    await handle.release();
  });

  it("steals a lock older than the stale window", async () => {
    await writeFile(
      lockPath,
      // Live pid + foreign host so liveness is skipped; only age makes it stale.
      JSON.stringify({
        pid: process.pid,
        host: "some-other-host",
        startedAt: Date.now() - 60_000,
      }),
    );
    const handle = await acquireLock(lockPath, { staleMs: 1000 });
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.host).toBe(hostname());
    await handle.release();
  });

  it("release is idempotent", async () => {
    const handle = await acquireLock(lockPath);
    await handle.release();
    await expect(releaseLock(lockPath)).resolves.toBeUndefined();
  });

  it("does NOT steal a same-host lock with an alive pid, however old", async () => {
    // A long-running same-host sync: alive pid, startedAt far in the past.
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: process.pid, // alive
        host: hostname(),
        startedAt: Date.now() - 24 * 60 * 60_000, // a day ago
      }),
    );
    // Even with a tiny stale window, the lock must NOT be stolen.
    await expect(acquireLock(lockPath, { staleMs: 1 })).rejects.toBeInstanceOf(
      LockError,
    );
    // The original lock content is preserved (not overwritten).
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.pid).toBe(process.pid);
    expect(data.startedAt).toBeLessThan(Date.now() - 60_000);
  });

  it("steals a same-host dead-pid lock regardless of age", async () => {
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: 2147483647, // effectively never alive
        host: hostname(),
        startedAt: Date.now(), // fresh, well within stale window
      }),
    );
    const handle = await acquireLock(lockPath, { staleMs: DAY_MS });
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.pid).toBe(process.pid);
    await handle.release();
  });

  it("reclaims a lock with a future startedAt", async () => {
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: process.pid, // alive
        host: "some-other-host", // cross-host → would otherwise be age-based
        startedAt: Date.now() + 10 * 60_000, // 10 min in the future
      }),
    );
    // A future timestamp can't belong to an honest lock; it's treated as
    // garbage → unreadable → reclaimable, even with a long stale window.
    const handle = await acquireLock(lockPath, { staleMs: DAY_MS });
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.host).toBe(hostname());
    expect(data.pid).toBe(process.pid);
    await handle.release();
  });

  it("reclaims a lock with a non-string host", async () => {
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        host: 12345, // garbage
        startedAt: Date.now(),
      }),
    );
    const handle = await acquireLock(lockPath, { staleMs: 1 });
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.host).toBe(hostname());
    await handle.release();
  });

  it("releaseLockSync removes the file and is safe when absent", async () => {
    const handle = await acquireLock(lockPath);
    expect(await fileExists(lockPath)).toBe(true);
    releaseLockSync(lockPath);
    expect(await fileExists(lockPath)).toBe(false);
    // Safe to call again when the file is already gone.
    expect(() => releaseLockSync(lockPath)).not.toThrow();
    // The async release should still resolve cleanly afterwards.
    await expect(handle.release()).resolves.toBeUndefined();
  });

  it("only one of many concurrent acquires wins while a live lock exists", async () => {
    const holder = await acquireLock(lockPath);
    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, () => acquireLock(lockPath)),
    );
    const fulfilled = attempts.filter((a) => a.status === "fulfilled");
    const rejected = attempts.filter((a) => a.status === "rejected");
    expect(fulfilled).toHaveLength(0);
    expect(rejected).toHaveLength(5);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(LockError);
    }
    // Releasing then re-acquiring works.
    await holder.release();
    const again = await acquireLock(lockPath);
    expect(again.path).toBe(lockPath);
    await again.release();
  });

  it("repeated stale-steal converges to a single winner", async () => {
    // Seed a stale (dead-pid, same-host) lock; many racers try to steal it.
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: 2147483647,
        host: hostname(),
        startedAt: Date.now(),
      }),
    );
    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        acquireLock(lockPath, { staleMs: DAY_MS }),
      ),
    );
    const fulfilled = attempts.filter(
      (a) => a.status === "fulfilled",
    ) as PromiseFulfilledResult<Awaited<ReturnType<typeof acquireLock>>>[];
    const rejected = attempts.filter((a) => a.status === "rejected");
    // Exactly one racer ends up holding the lock; the rest see the winner's
    // now-live lock and reject with LockError — never a spurious EEXIST throw.
    expect(fulfilled).toHaveLength(1);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(LockError);
    }
    const data = JSON.parse(await readFile(lockPath, "utf-8"));
    expect(data.pid).toBe(process.pid);
    await (
      fulfilled[0] as PromiseFulfilledResult<{ release: () => Promise<void> }>
    ).value.release();
  });
});

const DAY_MS = 24 * 60 * 60_000;
