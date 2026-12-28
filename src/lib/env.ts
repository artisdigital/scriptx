const PLACEHOLDER_VALUES = new Set([
  "",
  "none",
  "null",
  "undefined",
  "n/a",
  "na",
  "false",
  "empty",
]);

/**
 * Returns a trimmed environment variable value, or undefined if blank or set
 * to a placeholder string such as "none", "null", or "undefined".
 */
export function cleanEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (PLACEHOLDER_VALUES.has(trimmed.toLowerCase())) {
    return undefined;
  }
  return trimmed;
}

export function hasEnv(name: string): boolean {
  return Boolean(cleanEnv(name));
}
