import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { acquireLock, releaseLock, LockError } from "@src/utils/lockfile.js";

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
});
