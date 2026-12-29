/**
 * Normalize a user-entered bucket directory into the UI format:
 * - always starts and ends with `/`
 * - root is `/`
 */
export function normalizeDirectory(input: string): string {
  const trimmed = input.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed === "/") return "/";
  const segments = trimmed.split("/").filter(Boolean);
  if (segments.length === 0) return "/";
  return `/${segments.join("/")}/`;
}

/**
 * Validate that a directory is either root (`/`) or a single-level directory
 * (`/abc/`). Nested paths like `/abc/def/` are rejected.
 */
export function getDirectoryDepthError(input: string): string | null {
  const normalized = normalizeDirectory(input);
  if (normalized === "/") return null;
  const depth = normalized.slice(1, -1).split("/").length;
  if (depth > 1) {
    return "目录最多只能有一级，例如 /abc/";
  }
  return null;
}

/**
 * Convert a UI directory (`/photos/`) to an R2 object key prefix (`photos/`).
 * Root maps to an empty prefix.
 */
export function directoryToPrefix(directory: string): string {
  const normalized = normalizeDirectory(directory);
  return normalized === "/" ? "" : normalized.slice(1);
}

/**
 * Build an R2 object key from a directory and a file name.
 */
export function joinBucketKey(directory: string, name: string): string {
  return `${directoryToPrefix(directory)}${name}`;
}

/**
 * Convert an R2 object key back to its UI directory (`/photos/` or `/`).
 */
export function keyToDirectory(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? "/" : normalizeDirectory(key.slice(0, slash + 1));
}

/**
 * Normalize an arbitrary prefix coming from R2/API input into an R2 prefix.
 */
export function normalizePrefix(prefix?: string | null): string {
  if (!prefix) return "";
  const trimmed = prefix.trim().replace(/^\/+/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}
