/**
 * acs skill command
 *
 * Browse, suggest, and install skills from a catalog. The catalog source is
 * pluggable (`--catalog <path|https-url>`); without it, acs uses a small bundled
 * starter catalog. `install` writes the skill into the configured source tool's
 * skills directory, so a subsequent `acs sync` propagates it to the other tools.
 *
 * @since fork
 */

import { cwd } from "node:process";
import chalk from "chalk";
import { Command } from "commander";
import { getAdapter } from "@src/adapters/registry.js";
import { loadConfig } from "@src/core/config-manager.js";
import {
  loadCatalog,
  findSkill,
  suggestSkills,
  detectProjectTags,
} from "@src/core/skills-catalog.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import type { Skill } from "@src/types/models.js";
import { hashSkill } from "@src/utils/hash.js";

interface CatalogOpts {
  catalog?: string;
}

export interface InstallResult {
  ok: boolean;
  message: string;
  tool?: string;
}

/**
 * Install a catalog skill into the project's source-tool skills directory.
 * Returns a structured result (no process.exit) so it's testable.
 */
export async function installSkill(
  name: string,
  projectDir: string,
  opts: CatalogOpts = {},
): Promise<InstallResult> {
  const catalog = await loadCatalog(opts.catalog);
  const found = findSkill(catalog, name);
  if (!found) {
    return { ok: false, message: `Skill "${name}" not found in the catalog` };
  }

  let source: ToolName | undefined;
  let level: ConfigLevel = "project";
  try {
    const config = await loadConfig("project", projectDir, projectDir);
    source = config.source_tool;
    level = config.level;
  } catch {
    return {
      ok: false,
      message: "No .acs.json found — run `acs init` first",
    };
  }
  if (!source) return { ok: false, message: "config has no source_tool" };

  const skill: Skill = {
    name: found.name,
    description: found.description,
    content: found.content,
    hash: "",
  };
  skill.hash = hashSkill(skill);

  const adapter = getAdapter({ tool: source, baseDir: projectDir, level });
  const result = await adapter.writeSkills([skill]);
  return result.success
    ? { ok: true, message: `installed "${name}" into ${source}`, tool: source }
    : { ok: false, message: result.error ?? "write failed" };
}

async function listAction(opts: CatalogOpts): Promise<void> {
  const catalog = await loadCatalog(opts.catalog);
  console.log(
    `\n${chalk.bold("Available skills")}${opts.catalog ? chalk.dim(` (${opts.catalog})`) : ""}\n`,
  );
  for (const s of catalog.skills) {
    console.log(
      `  ${chalk.cyan(s.name)} ${chalk.dim(`[${s.tags.join(", ")}]`)}`,
    );
    console.log(`    ${s.description}`);
  }
  console.log("");
}

async function suggestAction(opts: CatalogOpts): Promise<void> {
  const catalog = await loadCatalog(opts.catalog);
  const tags = await detectProjectTags(cwd());
  const matches = suggestSkills(catalog, tags);
  console.log(
    `\n${chalk.bold("Suggested skills")} ${chalk.dim(`(detected: ${tags.join(", ")})`)}\n`,
  );
  if (matches.length === 0) {
    console.log(chalk.gray("  No matching skills in the catalog.\n"));
    return;
  }
  for (const s of matches) {
    console.log(
      `  ${chalk.cyan(s.name)} ${chalk.dim(`[${s.tags.join(", ")}]`)} — ${s.description}`,
    );
  }
  console.log(`\n${chalk.gray("Install with: acs skill install <name>")}\n`);
}

async function installAction(name: string, opts: CatalogOpts): Promise<void> {
  const result = await installSkill(name, cwd(), opts);
  if (result.ok) {
    console.log(
      chalk.green(
        `\n✓ ${result.message}. Run \`acs sync\` to propagate to your other tools.\n`,
      ),
    );
  } else {
    console.error(chalk.red(`\n✗ ${result.message}\n`));
    process.exit(1);
  }
}

export function createSkillCommand(): Command {
  const command = new Command("skill").description(
    "Browse, suggest, and install skills from a catalog",
  );

  command
    .command("list")
    .description("List skills available in the catalog")
    .option("--catalog <source>", "Catalog path or https URL")
    .action(listAction);

  command
    .command("suggest")
    .description("Suggest skills based on the project's detected tech stack")
    .option("--catalog <source>", "Catalog path or https URL")
    .action(suggestAction);

  command
    .command("install <name>")
    .description("Install a skill into your source tool's skills directory")
    .option("--catalog <source>", "Catalog path or https URL")
    .action(installAction);

  return command;
}
