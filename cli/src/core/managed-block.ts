/**
 * Managed text blocks.
 *
 * Idempotently insert / update / remove an acs-owned block inside a text file
 * (a git hook, `.gitignore`, ...) delimited by marker comments, leaving the rest
 * of the file untouched. Pure string functions — all I/O lives in the caller.
 *
 * @since fork
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const startMarker = (label: string): string => `# >>> ${label} >>>`;
const endMarker = (label: string): string => `# <<< ${label} <<<`;

const DEFAULT_LABEL = "acs managed";

/**
 * Insert the block if absent, or replace it in place if the markers already
 * exist. Content outside the markers is preserved.
 */
export function upsertManagedBlock(
  content: string,
  body: string,
  label: string = DEFAULT_LABEL,
): string {
  const start = startMarker(label);
  const end = endMarker(label);
  const block = `${start}\n${body.trim()}\n${end}`;

  const re = new RegExp(`${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}`);
  if (re.test(content)) {
    return content.replace(re, block);
  }

  if (content.length === 0) return `${block}\n`;
  const sep = content.endsWith("\n") ? "" : "\n";
  return `${content}${sep}\n${block}\n`;
}

/** Remove the managed block (and its surrounding blank lines), if present. */
export function removeManagedBlock(
  content: string,
  label: string = DEFAULT_LABEL,
): string {
  const start = startMarker(label);
  const end = endMarker(label);
  const re = new RegExp(
    `\\n*${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}\\n*`,
    "g",
  );
  return content
    .replace(re, "\n")
    .replace(/^\n+/, "")
    .replace(/\n{3,}/g, "\n\n");
}

/** True if the file content already contains the managed block. */
export function hasManagedBlock(
  content: string,
  label: string = DEFAULT_LABEL,
): boolean {
  return new RegExp(
    `${escapeRegExp(startMarker(label))}[\\s\\S]*?${escapeRegExp(endMarker(label))}`,
  ).test(content);
}
