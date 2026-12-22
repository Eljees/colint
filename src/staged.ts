import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  symlinkSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { locate, real } from "./paths.ts";
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err.code === "EPERM";
  }
}
// Sync work blocks signal handlers, so a cancelled check cannot clean up.
// The next check removes the snapshots of processes that no longer run.
function sweep() {
  for (const name of readdirSync(tmpdir())) {
    const pid = Number(/^colint-index-(\d+)-/.exec(name)?.[1]);
    if (pid && pid !== process.pid && !alive(pid))
      rmSync(join(tmpdir(), name), { recursive: true, force: true });
  }
}
export function staged<T>(
  root: string,
  config: string | undefined,
  fn: (dir: string, config?: string) => T,
) {
  const opts = {
    cwd: root,
    encoding: "utf8" as const,
    maxBuffer: 256 * 1024 * 1024,
  };
  if (execFileSync("git", ["rev-parse", "--show-prefix"], opts).trim())
    throw Error("Use the repository root for --staged.");
  if (execFileSync("git", ["ls-files", "--unmerged", "-z"], opts))
    throw Error("Resolve merge conflicts before checking staged changes.");
  sweep();
  const dir = real(
    mkdtempSync(join(tmpdir(), "colint-index-" + process.pid + "-")),
  );
  try {
    // The written tree is what a commit records, so it omits intent-to-add entries.
    const tree = execFileSync("git", ["write-tree"], opts).trim();
    const names: string[] = [];
    const links: [string, string][] = [];
    for (const row of execFileSync(
      "git",
      ["ls-tree", "-r", "-z", tree],
      opts,
    ).split("\0")) {
      if (!row) continue;
      const [mode, , sha] = row.slice(0, row.indexOf("\t")).split(" ");
      const path = row.slice(row.indexOf("\t") + 1);
      if (mode === "120000") links.push([path, sha]);
      else if (mode.startsWith("100")) names.push(path);
    }
    if (names.length)
      execFileSync(
        "git",
        [
          "checkout-index",
          "--ignore-skip-worktree-bits",
          "--prefix=" + dir + "/",
          "--stdin",
          "-z",
        ],
        { ...opts, input: names.join("\0") + "\0" },
      );
    for (const [path, sha] of links) {
      const target = execFileSync("git", ["cat-file", "blob", sha], opts);
      // A link into the repository must read the staged copy, and a relative
      // link out of it must still reach the same file from the snapshot.
      const named = resolve(root, dirname(path), target),
        original = locate(root, named),
        outside = relative(root, original).startsWith("..");
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      symlinkSync(
        outside
          ? isAbsolute(target)
            ? target
            : original
          : isAbsolute(target) || original !== named
            ? join(dir, relative(root, original))
            : target,
        join(dir, path),
      );
    }
    const packages = new Set([
      ".",
      ...[...names, ...links.map(([path]) => path)]
        .filter((f) => f.endsWith("/package.json"))
        .map(dirname),
    ]);
    for (const workspace of packages) {
      const deps = join(workspace, "node_modules");
      if (existsSync(join(root, deps)) && !existsSync(join(dir, deps)))
        symlinkSync(join(root, deps), join(dir, deps), "dir");
    }
    const rel = config ? relative(root, locate(root, config)) : undefined;
    return fn(dir, rel && !rel.startsWith("..") ? join(dir, rel) : config);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
