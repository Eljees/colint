import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { inside } from "./visibility.ts";
/** The path without symbolic links, also when its last parts do not exist. */
export function real(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(real(parent), basename(full));
  }
}
/**
 * The path under a real root, for a path that can reach the root through a
 * symbolic link. A link inside the root keeps its own name, because the
 * inventory lists the link and not its target.
 */
export function locate(root: string, path: string): string {
  const full = resolve(path);
  if (inside(full, root)) return full;
  if (real(full) === root) return root;
  return join(real(dirname(full)), basename(full));
}
