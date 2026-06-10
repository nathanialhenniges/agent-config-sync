import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { atomicWrite } from "./atomic-write.js";
import * as fileOps from "./file-ops.js";

export interface SupportFileDiagnostic {
  code:
    | "support-file-outside-root"
    | "broken-support-symlink"
    | "support-file-cycle";
  path: string;
  message: string;
}

export async function readSupportFiles(
  rootDir: string,
  options?: {
    exclude?: (relativePath: string) => boolean;
    onDiagnostic?: (diagnostic: SupportFileDiagnostic) => void;
  },
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const canonicalRoot = await realpath(rootDir);
  await readSupportFilesRecursive(
    rootDir,
    rootDir,
    canonicalRoot,
    new Set<string>(),
    result,
    options,
  );
  return result;
}

async function readSupportFilesRecursive(
  currentDir: string,
  rootDir: string,
  canonicalRoot: string,
  visitedDirectories: Set<string>,
  result: Record<string, string>,
  options?: {
    exclude?: (relativePath: string) => boolean;
    onDiagnostic?: (diagnostic: SupportFileDiagnostic) => void;
  },
): Promise<void> {
  const canonicalDirectory = await realpath(currentDir);
  if (visitedDirectories.has(canonicalDirectory)) {
    options?.onDiagnostic?.({
      code: "support-file-cycle",
      path: currentDir,
      message: `Skipped cyclic support directory: ${currentDir}`,
    });
    return;
  }
  visitedDirectories.add(canonicalDirectory);

  const entries = await fileOps.readdir(currentDir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name);
    const relativePath = relative(rootDir, fullPath).split(sep).join("/");

    if (options?.exclude?.(relativePath)) {
      continue;
    }

    let targetPath = fullPath;
    let targetStats;
    const pathStats = await lstat(fullPath);

    if (pathStats.isSymbolicLink()) {
      try {
        targetPath = await realpath(fullPath);
        const fromRoot = relative(canonicalRoot, targetPath);
        if (
          fromRoot === ".." ||
          fromRoot.startsWith(`..${sep}`) ||
          isAbsolute(fromRoot)
        ) {
          options?.onDiagnostic?.({
            code: "support-file-outside-root",
            path: fullPath,
            message: `Skipped support file outside skill directory: ${fullPath}`,
          });
          continue;
        }
        targetStats = await stat(fullPath);
      } catch {
        options?.onDiagnostic?.({
          code: "broken-support-symlink",
          path: fullPath,
          message: `Skipped broken support-file symlink: ${fullPath}`,
        });
        continue;
      }
    } else {
      targetStats = pathStats;
    }

    if (targetStats.isDirectory()) {
      await readSupportFilesRecursive(
        fullPath,
        rootDir,
        canonicalRoot,
        visitedDirectories,
        result,
        options,
      );
      continue;
    }

    const content = await readFile(targetPath, "utf-8");
    result[relativePath] = content;
  }
}

export async function writeSupportFiles(
  rootDir: string,
  supportFiles?: Record<string, string>,
): Promise<void> {
  if (!supportFiles) {
    return;
  }

  for (const [relativePath, content] of Object.entries(supportFiles)) {
    const filePath = join(rootDir, relativePath);
    // Defense-in-depth: never let a key escape the skill directory, even if a
    // crafted plan/manifest supplies one (read paths already enforce this).
    const fromRoot = relative(rootDir, filePath);
    if (
      fromRoot === ".." ||
      fromRoot.startsWith(`..${sep}`) ||
      isAbsolute(fromRoot)
    ) {
      continue;
    }
    await fileOps.ensureDir(dirname(filePath));
    await atomicWrite(filePath, content);
  }
}
