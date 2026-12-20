import { readdirSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import { ResolverFactory } from "oxc-resolver";
import { parse as jsonc } from "jsonc-parser";
import { exports as exported } from "resolve.exports";
import { matches, settingsFor, validate, type Config } from "./config.ts";
import { inside } from "./visibility.ts";
import type { Request } from "./source.ts";
export const isSource = (f: string) => /\.[mc]?[jt]sx?$/.test(f);
export const skip = new Set([
  "node_modules",
  ".git",
  ".colint",
  ".venv",
  "dist",
  "coverage",
  ".turbo",
  ".output",
  ".next",
]);
export function inventory(root: string, ignore: string[]) {
  let paths: string[] = [];
  if (existsSync(join(root, ".git"))) {
    paths = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    )
      .split("\0")
      .filter(
        (f) =>
          !!f &&
          !f.split("/").some((s) => skip.has(s)) &&
          existsSync(join(root, f)),
      );
  } else {
    function walk(dir: string) {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        if (skip.has(e.name)) continue;
        const path = join(dir, e.name);
        if (e.isDirectory()) walk(path);
        else if (e.isFile()) paths.push(path);
      }
    }
    walk(".");
  }
  return Array.from(new Set(paths.filter((f) => !matches(f, ignore)))).sort();
}
type Manifest = {
  name?: string;
  exports?: unknown;
  main?: string;
  bin?: string | Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};
export type Workspace = {
  dir: string;
  name: string;
  role?: string;
  pkg: Manifest;
};
export type Edge = Request & {
  from: string;
  to?: string;
  workspace?: Workspace;
  public?: boolean;
  external?: boolean;
};
export const packageName = (spec: string) =>
  spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");
export function group(file: string, groups?: Record<string, string[]>) {
  const names = Object.entries(groups ?? {})
    .filter(([, p]) => matches(file, p))
    .map(([n]) => n);
  if (names.length > 1)
    throw Error("Conflicting groups for " + file + " in " + names.join(", "));
  return names[0] as string | undefined;
}
function targets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object"
    ? Object.values(value).flatMap(targets)
    : [];
}
function pathKeys(file: string, depth = 0): string[] {
  if (depth > 16) return [];
  let ts: any;
  try {
    ts = jsonc(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  if (ts?.compilerOptions?.paths) return Object.keys(ts.compilerOptions.paths);
  const parents = [ts?.extends ?? []].flat().reverse();
  for (const parent of parents) {
    if (typeof parent !== "string") continue;
    let path: string | undefined;
    if (parent.startsWith(".") || parent.startsWith("/")) {
      path = resolve(dirname(file), parent);
      if (!existsSync(path) && existsSync(path + ".json")) path += ".json";
    } else
      for (const name of [parent, parent + "/tsconfig.json"])
        try {
          path = createRequire(file).resolve(name);
          break;
        } catch {}
    if (!path || !existsSync(path)) continue;
    const keys = pathKeys(path, depth + 1);
    if (keys.length) return keys;
  }
  return [];
}
export class Project {
  root: string;
  cfg: Config;
  files: string[] = [];
  paths: Set<string>;
  workspaces = new Map<string, Workspace>();
  named = new Map<string, Workspace>();
  entries = new Set<string>();
  broad = new Set<string>();
  options = new Map<string, ReturnType<typeof settingsFor>>();
  private resolvers = new Map<string, ResolverFactory>();
  private owners = new Map<string, Workspace>();
  private localAliases = new Map<string, string[]>();
  constructor(root: string, config: Config, editor = false) {
    this.root = resolve(root);
    this.cfg = validate(config);
    const paths = inventory(this.root, this.cfg.ignore ?? []);
    this.paths = new Set(paths);
    for (const f of new Set([
      "package.json",
      ...paths.filter((p) => p.endsWith("/package.json")),
    ])) {
      const dir = dirname(f);
      const pkg: Manifest = existsSync(resolve(root, f))
        ? JSON.parse(readFileSync(resolve(root, f), "utf8"))
        : {};
      const role = group(
        dir,
        this.cfg.workspaces ?? {
          applications: ["apps/*"],
          libraries: ["packages/*"],
        },
      );
      const w = { dir, pkg, role, name: pkg.name ?? dir };
      if (pkg.name && this.named.has(pkg.name))
        throw Error("Duplicate workspace name " + pkg.name);
      this.workspaces.set(dir, w);
      if (pkg.name) this.named.set(pkg.name, w);
      for (const target of [
        ...targets(pkg.exports),
        ...targets(pkg.main),
        ...targets(pkg.bin),
      ]) {
        if (!target.includes("*")) this.entries.add(join(dir, target));
      }
      if (
        pkg.exports &&
        typeof pkg.exports === "object" &&
        Object.hasOwn(pkg.exports, "./*") &&
        (pkg.exports as Record<string, unknown>)["./*"] !== null
      )
        this.broad.add(f);
    }
    if (!editor)
      for (const f of paths)
        if (isSource(f)) {
          group(f, this.cfg.layers);
          if (!this.generated(f)) this.files.push(f);
        }
  }
  settings(file: string) {
    let s = this.options.get(file);
    if (!s) {
      s = settingsFor(file, this.cfg);
      this.options.set(file, s);
    }
    return s;
  }
  generated(file: string) {
    return matches(file, this.settings(file).generated);
  }
  test(file: string) {
    return matches(file, this.settings(file).tests);
  }
  dev(file: string) {
    return this.test(file) || matches(file, this.settings(file).development);
  }
  fixed(file: string) {
    return (
      this.entries.has(file) ||
      matches(file, this.settings(file).entrypoints) ||
      /\.d\.[mc]?ts$/.test(file) ||
      /^(?:.*\/)?colint.config.ts$/.test(file)
    );
  }
  owner(f: string) {
    const cached = this.owners.get(f);
    if (cached) return cached;
    let d = dirname(f);
    while (!this.workspaces.has(d) && d !== ".") {
      const next = dirname(d);
      if (next === d) break;
      d = next;
    }
    const ws = this.workspaces.get(d) ?? this.workspaces.get(".")!;
    this.owners.set(f, ws);
    return ws;
  }
  private resolver(file: string, require = false) {
    const aliases = this.settings(file).aliases,
      key = JSON.stringify([aliases, require]);
    let r = this.resolvers.get(key);
    if (!r) {
      r = new ResolverFactory({
        tsconfig: "auto",
        extensions: [
          ".ts",
          ".tsx",
          ".mts",
          ".cts",
          ".js",
          ".jsx",
          ".mjs",
          ".cjs",
          ".json",
          ".d.ts",
        ],
        extensionAlias: {
          ".js": [".ts", ".tsx", ".js"],
          ".mjs": [".mts", ".mjs"],
          ".cjs": [".cts", ".cjs"],
          ".jsx": [".tsx", ".jsx"],
        },
        conditionNames: ["node", require ? "require" : "import", "default"],
        alias: Object.fromEntries(
          Object.entries(aliases).map(([k, v]) => [k, [resolve(this.root, v)]]),
        ),
      });
      this.resolvers.set(key, r);
    }
    return r;
  }
  private alias(from: string, spec: string) {
    const dir = dirname(from);
    let keys = this.localAliases.get(dir);
    if (!keys) {
      keys = [];
      let d = dir;
      while (true) {
        const path = join(this.root, d, "tsconfig.json");
        if (existsSync(path)) {
          keys = pathKeys(path);
          break;
        }
        if (d === ".") break;
        d = dirname(d);
      }
      this.localAliases.set(dir, keys);
    }
    return (
      keys.some((k) =>
        k.endsWith("*") ? spec.startsWith(k.slice(0, -1)) : k === spec,
      ) ||
      Object.keys(this.settings(from).aliases).some(
        (k) => spec === k || spec.startsWith(k + "/"),
      )
    );
  }
  // JavaScript specifiers can name TypeScript sources, so only the resolver
  // can choose between a tracked .js file and its .ts sibling.
  private exact(path: string) {
    return this.paths.has(path) && !/\.[mc]?jsx?$/.test(path);
  }
  edge(from: string, request: Request): Edge {
    const e: Edge = { ...request, from };
    const s = request.spec;
    if (e.dynamic) return e;
    if (s.startsWith("node:") || matches(s, this.cfg.external))
      return { ...e, external: true };
    const ws = this.named.get(packageName(s));
    const resolver = this.resolver(from, request.require);
    let path: string | undefined;
    if (ws) {
      e.workspace = ws;
      let target: string | undefined;
      try {
        target = exported(ws.pkg, s, {
          require: request.require,
          conditions: request.typeOnly ? ["types"] : [],
        })?.[0];
      } catch {}
      e.public = !!target;
      if (this.alias(from, s))
        path = resolver.resolveFileSync(resolve(this.root, from), s).path;
      if (!path) {
        if (!target) return e;
        const dest = join(ws.dir, target);
        if (!inside(dest, ws.dir) || dest.startsWith("../")) return e;
        path = this.exact(dest)
          ? dest
          : resolver.sync(join(this.root, ws.dir), target).path;
      }
    } else {
      const rel = s.startsWith(".");
      if (rel && this.exact(join(dirname(from), s)))
        path = join(dirname(from), s);
      else {
        path = resolver.resolveFileSync(resolve(this.root, from), s).path;
        if (
          !path &&
          !rel &&
          !s.startsWith("#") &&
          !s.startsWith("/") &&
          !this.alias(from, s)
        )
          return { ...e, external: true };
      }
    }
    if (!path) return e;
    const file = path.startsWith("/") ? relative(this.root, path) : path;
    if (file.split("/").includes("node_modules"))
      return { ...e, external: true };
    if (file === ".." || file.startsWith("../")) return e;
    e.to = file;
    e.workspace = this.owner(file);
    return e;
  }
}
