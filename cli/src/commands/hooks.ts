/**
 * acs hooks command
 *
 * Team-onboarding automation: install git hooks (post-merge / post-checkout)
 * that re-run `acs sync` after a pull/checkout, plus a managed `.gitignore`
 * block for acs's local backup artifacts. The hook skips gracefully when `acs`
 * isn't on PATH (so checkouts never fail just because acs isn't installed) —
 * this fits the run-from-source / no-npm-publish setup.
 *
 * @since fork
 */

import { chmod, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { cwd } from "node:process";
import chalk from "chalk";
import { Command } from "commander";
import {
  upsertManagedBlock,
  removeManagedBlock,
} from "@src/core/managed-block.js";
import { atomicWrite } from "@src/utils/atomic-write.js";

const GIT_HOOKS = ["post-merge", "post-checkout"] as const;

/** The acs-owned body inserted into each git hook. */
const HOOK_BODY = `# Re-sync AI tool configs after checkout/merge.
# Skips silently when acs isn't installed or no project config exists.
if command -v acs >/dev/null 2>&1 && [ -f .acs.json ]; then
  acs sync --yes || true
fi`;

/** Ignore acs's local backup artifacts (written next to files during sync). */
const GITIGNORE_BODY = `.acs-backup-*
*.acs-backup-*`;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readOr(path: string, fallback: string): Promise<string> {
  try {
    return await readFile(path, "utf-8");
  } catch {
    return fallback;
  }
}

interface HooksResult {
  written: string[];
  skipped: string[];
}

export async function installHooks(projectDir: string): Promise<HooksResult> {
  const written: string[] = [];
  const skipped: string[] = [];

  const hooksDir = join(projectDir, ".git", "hooks");
  if (await exists(join(projectDir, ".git"))) {
    await mkdir(hooksDir, { recursive: true });
    for (const name of GIT_HOOKS) {
      const path = join(hooksDir, name);
      const current = await readOr(path, "#!/bin/sh\n");
      const next = upsertManagedBlock(current, HOOK_BODY);
      await atomicWrite(path, next);
      await chmod(path, 0o755);
      written.push(join(".git", "hooks", name));
    }
  } else {
    skipped.push(".git not found — git hooks not installed");
  }

  // Managed .gitignore block for backup artifacts.
  const gitignorePath = join(projectDir, ".gitignore");
  const current = await readOr(gitignorePath, "");
  const next = upsertManagedBlock(current, GITIGNORE_BODY);
  if (next !== current) {
    await atomicWrite(gitignorePath, next);
    written.push(".gitignore");
  } else {
    skipped.push(".gitignore already up to date");
  }

  return { written, skipped };
}

export async function uninstallHooks(projectDir: string): Promise<HooksResult> {
  const written: string[] = [];
  const skipped: string[] = [];

  const hooksDir = join(projectDir, ".git", "hooks");
  for (const name of GIT_HOOKS) {
    const path = join(hooksDir, name);
    if (!(await exists(path))) continue;
    const current = await readFile(path, "utf-8");
    const next = removeManagedBlock(current);
    if (next !== current) {
      await atomicWrite(path, next);
      written.push(join(".git", "hooks", name));
    }
  }

  const gitignorePath = join(projectDir, ".gitignore");
  if (await exists(gitignorePath)) {
    const current = await readFile(gitignorePath, "utf-8");
    const next = removeManagedBlock(current);
    if (next !== current) {
      await atomicWrite(gitignorePath, next);
      written.push(".gitignore");
    }
  }

  if (written.length === 0) skipped.push("no acs-managed hooks found");
  return { written, skipped };
}

function report(verb: string, result: HooksResult): void {
  console.log(`\n${chalk.bold(`acs hooks ${verb}`)}`);
  for (const w of result.written) console.log(`  ${chalk.green("✓")} ${w}`);
  for (const s of result.skipped) console.log(`  ${chalk.gray("–")} ${s}`);
  console.log("");
}

export function createHooksCommand(): Command {
  const command = new Command("hooks").description(
    "Install/remove git hooks + .gitignore that auto-run `acs sync`",
  );

  command
    .command("install")
    .description("Install post-merge/post-checkout hooks + .gitignore block")
    .action(async () => {
      report("install", await installHooks(cwd()));
    });

  command
    .command("uninstall")
    .description("Remove the acs-managed hooks and .gitignore block")
    .action(async () => {
      report("uninstall", await uninstallHooks(cwd()));
    });

  return command;
}
