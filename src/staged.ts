import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative } from "node:path";
import { isSource } from "./project.ts";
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
  const dir = mkdtempSync(join(tmpdir(), "colint-index-"));
  try {
    const names: string[] = [];
    for (const row of execFileSync(
      "git",
      ["ls-files", "--stage", "-z"],
      opts,
    ).split("\0")) {
      if (!row) continue;
      const [mode, , stage] = row.slice(0, row.indexOf("\t")).split(" ");
      const path = row.slice(row.indexOf("\t") + 1);
      if (stage !== "0")
        throw Error("Resolve merge conflicts before checking staged changes.");
      if (mode === "120000" && isSource(path))
        throw Error("Unsupported staged source symlink " + path);
      if (mode.startsWith("100")) names.push(path);
    }
    if (names.length)
      execFileSync(
        "git",
        ["checkout-index", "--prefix=" + dir + "/", "--stdin", "-z"],
        { ...opts, input: names.join("\0") + "\0" },
      );
    const packages = new Set([
      ".",
      ...names.filter((f) => f.endsWith("/package.json")).map(dirname),
    ]);
    for (const workspace of packages) {
      const deps = join(workspace, "node_modules");
      if (existsSync(join(root, deps)) && !existsSync(join(dir, deps)))
        symlinkSync(join(root, deps), join(dir, deps), "dir");
    }
    const rel = config ? relative(root, resolve(config)) : undefined;
    return fn(dir, rel && !rel.startsWith("..") ? join(dir, rel) : config);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
