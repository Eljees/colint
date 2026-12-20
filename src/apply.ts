import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { posix, resolve as absolute } from "node:path";
import pm from "picomatch";
import { exports as exported, imports as imported } from "resolve.exports";
import {
  extensionAlias,
  extensions,
  packageName,
  wildcard,
  type Edge,
  type Project,
} from "./project.ts";
import type { Reference } from "./source.ts";
import { inside } from "./visibility.ts";
const { dirname, join, relative } = posix;
/** `subject` names the module that a test moves with; the two form one move group. */
export type Move = { from: string; to: string; subject?: string };
/** `files` lists the original paths that the risk covers; an empty list covers the whole plan. */
export type Risk = { message: string; files: string[] };
/** The parsed imports and references of each original file. */
export type Graph = {
  p: Project;
  sources: Map<string, Edge[]>;
  references: Map<string, Reference[]>;
};
type Spot = { line: number; column: number };
/** `file` is the path before the moves and `path` the path after them. */
export type Edit = Spot & {
  file: string;
  path: string;
  spec: string;
  next: string;
  range: [number, number];
};
/**
 * `holds` lists the moves that break the specifier; an empty list asks for a
 * manual check only. `shadow` is set when the resolver reaches another file
 * first, and `involved` lists each moved file of that clash.
 */
export type Review = Spot & {
  file: string;
  path: string;
  spec: string;
  reason: string;
  holds: string[];
  shadow?: { first: string; involved: string[] };
};
export type Skip = Move & { risk: string };
export type Changed = Spot & {
  path: string;
  spec: string;
  expected: string;
  actual?: string;
};
const relativeSpec = (s: string) => /^\.\.?(?:\/|$)/.test(s);
const extension = /^(?:\/index)?(?:\.[A-Za-z0-9]+)+$/;
const script = /\.[mc]?jsx?$/;
/**
 * The rule that turned the path a specifier names into the resolved file. The
 * same rule must turn the new file back into a path, so an import keeps its
 * extension, its index form or its JavaScript extension for a TypeScript file.
 */
function style(base: string, target: string) {
  const rest = target.startsWith(base) ? target.slice(base.length) : undefined;
  if (rest === "") return (t: string) => t;
  if (rest !== undefined && extension.test(rest))
    return (t: string) =>
      t.endsWith(rest) ? t.slice(0, -rest.length) : undefined;
  const js = script.exec(base)?.[0];
  if (!js) return;
  const stem = base.slice(0, -js.length),
    swapped = target.startsWith(stem) ? target.slice(stem.length) : "";
  if (extension.test(swapped))
    return (t: string) =>
      t.endsWith(swapped) ? t.slice(0, -swapped.length) + js : undefined;
}
/**
 * `base` is the path that the specifier names. The resolver tries extensions
 * and index files on it only when `probe` is true; package maps name exact files.
 */
type Form = {
  base: string;
  probe: boolean;
  make: (path: string, from: string) => unknown;
};
/** The files that the resolver tries for a path, in its order. */
function probes(path: string) {
  const ext = /\.[^./]+$/.exec(path)?.[0];
  const swap = ext ? extensionAlias[ext] : undefined;
  const own = swap ? swap.map((x) => path.slice(0, -ext!.length) + x) : [path];
  return [
    ...own,
    ...extensions.map((x) => path + x),
    ...extensions.map((x) => path + "/index" + x),
  ];
}
const MARK = "__colint_star__";
/**
 * Package `exports` and `imports` map specifiers to files; the inverse tries
 * each key and keeps a specifier only when the forward map gives the file back.
 */
function invert(
  field: unknown,
  dir: string,
  spec: (key: string) => string,
  forward: (spec: string) => string | undefined,
  path: string,
) {
  const keys =
    field && typeof field === "object" && !Array.isArray(field)
      ? Object.keys(field).filter((k) => /^[.#]/.test(k))
      : [];
  for (const key of keys.length ? keys : ["."]) {
    let found: string | undefined;
    const target = forward(spec(key.replace("*", MARK)));
    if (!target) continue;
    const full = join(dir, target),
      i = full.indexOf(MARK);
    if (!key.includes("*")) {
      if (full === path) found = spec(key);
    } else if (i >= 0) {
      const head = full.slice(0, i),
        tail = full.slice(i + MARK.length);
      if (
        path.length >= head.length + tail.length &&
        path.startsWith(head) &&
        path.endsWith(tail)
      )
        found = spec(
          key.replace("*", path.slice(head.length, path.length - tail.length)),
        );
    }
    const back = found && forward(found);
    if (found && back && join(dir, back) === path) return found;
  }
}
function attempt<T>(f: () => T) {
  try {
    return f();
  } catch {}
}
function forms(p: Project, e: Edge): Form[] {
  const s = e.spec;
  if (relativeSpec(s)) {
    const slash = /[^.]\/$|^\.\.?\/$/.test(s) ? "/" : "";
    return [
      {
        base: join(dirname(e.from), s).replace(/(.)\/$/, "$1"),
        probe: true,
        make: (path, from) => {
          const r = relative(dirname(from), path) || ".";
          return (relativeSpec(r) ? r : "./" + r) + slash;
        },
      },
    ];
  }
  const options = {
    require: e.require,
    conditions: e.typeOnly ? ["types"] : [],
  };
  if (e.mapped) {
    const out: Form[] = [];
    const aliases = Object.entries(p.settings(e.from).aliases);
    const alias = (path: string) => {
      for (const [k, v] of aliases) {
        if (path === v) return k.replace(/\$$/, "");
        if (!k.endsWith("$") && inside(path, v))
          return k + "/" + relative(v, path);
      }
    };
    for (const [k, v] of aliases) {
      const exact = k.endsWith("$") ? k.slice(0, -1) : k;
      if (s === exact) out.push({ base: v, probe: true, make: alias });
      else if (!k.endsWith("$") && s.startsWith(k + "/"))
        out.push({
          base: join(v, s.slice(k.length + 1)),
          probe: true,
          make: alias,
        });
    }
    const mappings = p.mappings(e.from);
    // TypeScript prefers an exact key, then the pattern with the longest prefix.
    const chosen = (spec: string) =>
      mappings
        .filter(([k]) => wildcard(k, spec))
        .sort(
          ([a], [b]) =>
            Number(b.includes("*") ? b.indexOf("*") : Infinity) -
            Number(a.includes("*") ? a.indexOf("*") : Infinity),
        )[0];
    const bases = (spec: string) => {
      const [k, values] = chosen(spec) ?? ["", []];
      const star = k.indexOf("*");
      const x =
        star < 0 ? "" : spec.slice(star, spec.length - (k.length - star - 1));
      return values.map((v) => v.replace("*", x));
    };
    const path = (target: string) => {
      for (const [k, values] of mappings)
        for (const v of values) {
          const star = v.indexOf("*");
          let spec: string | undefined;
          if (star < 0) {
            if (v === target && !k.includes("*")) spec = k;
          } else if (k.includes("*")) {
            const head = v.slice(0, star),
              tail = v.slice(star + 1);
            if (
              target.length >= head.length + tail.length &&
              target.startsWith(head) &&
              target.endsWith(tail)
            )
              spec = k.replace(
                "*",
                target.slice(head.length, target.length - tail.length),
              );
          }
          if (spec && bases(spec).includes(target)) return spec;
        }
    };
    for (const base of bases(s)) out.push({ base, probe: true, make: path });
    return out;
  }
  const ws = p.named.get(packageName(s));
  if (ws) {
    const forward = (spec: string) =>
      attempt(() => exported(ws.pkg, spec, options)?.[0]);
    const target = forward(s);
    if (!target) return [];
    return [
      {
        base: join(ws.dir, target),
        probe: false,
        make: (path) =>
          invert(
            ws.pkg.exports,
            ws.dir,
            (k) => ws.name + k.slice(1),
            forward,
            path,
          ),
      },
    ];
  }
  if (s.startsWith("#")) {
    const owner = p.owner(e.from);
    const forward = (spec: string) => {
      const t = attempt(() => imported(owner.pkg, spec, options)?.[0]);
      return t && relativeSpec(t) ? t : undefined;
    };
    const target = forward(s);
    if (!target) return [];
    return [
      {
        base: join(owner.dir, target),
        probe: false,
        make: (path) =>
          invert(owner.pkg.imports, owner.dir, (k) => k, forward, path),
      },
    ];
  }
  return [];
}
/** The form of the specifier whose path the resolver turned into the target. */
function named(p: Project, e: Edge) {
  for (const f of forms(p, e)) {
    const back = style(f.base, e.to!);
    if (back) return { ...f, back };
  }
}
/** Gives the specifier that reaches `target` from `from` in the form of the old specifier. */
function respec(p: Project, e: Edge, target: string, from: string) {
  for (const f of forms(p, e)) {
    const back = style(f.base, e.to!);
    if (!back) continue;
    const path = back(target);
    const spec = path === undefined ? undefined : f.make(path, from);
    if (typeof spec === "string") return { spec, path: path!, probe: f.probe };
  }
}
export type Rewrite = { edits: Edit[]; reviews: Review[] };
/**
 * Finds every specifier that the moves break. A specifier that is not a plain
 * string, or that has no equal form at the new place, goes to manual review.
 */
export function rewrite(session: Graph, moves: Move[]): Rewrite {
  const p = session.p;
  const moved = new Map(moves.map((m) => [m.from, m.to]));
  const at = (f: string) => moved.get(f) ?? f;
  const touched = new Set(moves.map((m) => p.owner(m.from).dir));
  const arriving = new Map(moves.map((m) => [m.to, m.from]));
  const landing = new Set(moves.map((m) => dirname(m.to)));
  const files = new Map<string, boolean>();
  const present = (path: string) => {
    if (arriving.has(path)) return true;
    if (moved.has(path)) return false;
    let f = files.get(path);
    if (f === undefined) {
      f = !!attempt(() => statSync(absolute(p.root, path)).isFile());
      files.set(path, f);
    }
    return f;
  };
  /** The file that the resolver finds before `target` after the moves. */
  const shadow = (path: string, target: string) => {
    for (const c of probes(path)) {
      if (c === target) return;
      if (present(c)) return c;
    }
  };
  const texts = new Map<string, string>();
  const text = (file: string) => {
    let t = texts.get(file);
    if (t === undefined) {
      t = readFileSync(absolute(p.root, file), "utf8");
      texts.set(file, t);
    }
    return t;
  };
  const edits: Edit[] = [],
    reviews: Review[] = [];
  const review = (
    file: string,
    r: Spot & { spec?: string },
    reason: string,
    holds: string[] = [],
    shadow?: Review["shadow"],
  ) =>
    reviews.push({
      file,
      path: at(file),
      line: r.line,
      column: r.column,
      spec: r.spec ?? "<computed>",
      reason,
      holds,
      ...(shadow && { shadow }),
    });
  const involved = (...files: string[]) =>
    [...new Set(files)].filter((f) => at(f) !== f);
  // Keeping the target in place is enough when only the target moved or when
  // the specifier does not depend on the importer.
  const culprit = (file: string, target: string) => [
    at(target) !== target ? target : file,
  ];
  function change(
    file: string,
    r: Spot & { spec: string; range?: [number, number] },
    next: string,
    goal: string,
    holds: string[],
  ) {
    if (next === r.spec) return;
    if (!r.range)
      return review(
        file,
        r,
        "The specifier is not a plain string. Change it to reach " + goal,
        holds,
      );
    const source = text(file),
      quote = source[r.range[0]];
    if (
      next.includes(quote) ||
      /[\\\n\r]/.test(next) ||
      (quote === "`" && next.includes("${"))
    )
      return review(file, r, "The new specifier needs escapes: " + next, holds);
    edits.push({
      file,
      path: at(file),
      line: r.line,
      column: r.column,
      spec: r.spec,
      next,
      range: r.range,
    });
  }
  function update(
    file: string,
    r: Spot & { spec: string; range?: [number, number] },
    e: Edge,
  ) {
    const to = e.to!,
      source = at(file),
      target = at(to);
    // Package, alias and import map specifiers do not depend on the place of
    // the importer; the check after the moves finds a changed configuration.
    if (target === to && (source === file || !relativeSpec(r.spec))) {
      if (!landing.has(dirname(to)) && !landing.has(dirname(dirname(to))))
        return;
      const f = named(p, e),
        other = f?.probe ? shadow(f.base, to) : undefined;
      if (other)
        review(
          file,
          r,
          "The moved file " + other + " takes the place of " + to,
          [arriving.get(other) ?? to],
          { first: other, involved: involved(file, arriving.get(other)!) },
        );
      return;
    }
    const next = respec(p, e, target, source),
      holds = culprit(file, to);
    if (next === undefined)
      return review(
        file,
        r,
        "No specifier of the same form reaches " + target + " from " + source,
        holds,
      );
    const other = next.probe ? shadow(next.path, target) : undefined;
    if (other)
      return review(
        file,
        r,
        "The specifier " +
          next.spec +
          " reaches " +
          other +
          " before " +
          target,
        [arriving.has(other) ? arriving.get(other)! : holds[0]],
        {
          first: other,
          involved: involved(file, to, arriving.get(other) ?? file),
        },
      );
    change(file, r, next.spec, target, holds);
  }
  function url(file: string, r: Reference & { spec: string }) {
    const spec = r.spec.replace(/[?#].*$/, "");
    if (!relativePath(spec)) return;
    const path = join(dirname(file), spec).replace(/(.)\/$/, "$1"),
      source = at(file),
      target = at(path);
    if (source === file && target === path) return;
    if (!existsSync(absolute(p.root, path)))
      return review(file, r, "Cannot find the file of the URL at " + path, [
        file,
      ]);
    let next = relative(dirname(source), target) || ".";
    if (relativeSpec(r.spec) && !relativeSpec(next)) next = "./" + next;
    if (spec.endsWith("/") && !next.endsWith("/")) next += "/";
    change(
      file,
      r,
      next + r.spec.slice(spec.length),
      target,
      culprit(file, path),
    );
  }
  function glob(file: string, r: Reference & { spec: string }) {
    const pattern = r.spec.replace(/^!/, "");
    if (at(file) !== file)
      return review(file, r, "Glob pattern in a moved file", [file]);
    if (!relativeSpec(pattern))
      return review(file, r, "Glob pattern outside the importer. Check it");
    const match = pm(join(dirname(file), pattern), { dot: true });
    // The glob result is keyed by path, so a file that moves inside the pattern
    // also changes what the code reads.
    const hit = moves.filter((m) => match(m.from) || match(m.to));
    if (hit.length)
      review(
        file,
        r,
        "The glob pattern matches a moved file",
        hit.map((m) => m.from),
      );
  }
  for (const [file, edges] of session.sources) {
    const near = touched.has(p.owner(file).dir);
    for (const e of edges) {
      if (e.dynamic) {
        if (near) review(file, e, "Computed specifier. Check its target");
      } else if (e.to) update(file, e, e);
      else if (at(file) !== file && relativeSpec(e.spec))
        review(file, e, "Unresolved relative specifier in a moved file", [
          file,
        ]);
    }
    for (const r of session.references.get(file) ?? []) {
      if (r.spec === undefined) {
        if (near) review(file, r, "Computed " + r.kind + " path. Check it");
        continue;
      }
      const ref = r as Reference & { spec: string };
      if (r.kind === "url") url(file, ref);
      else if (r.kind === "glob") {
        if (near) glob(file, ref);
      } else {
        const e = p.edge(file, {
          spec: r.spec,
          line: r.line,
          column: r.column,
        });
        if (e.to) update(file, ref, e);
        else if (at(file) !== file && relativeSpec(r.spec))
          review(file, r, "Unresolved relative mock path in a moved file", [
            file,
          ]);
      }
    }
  }
  return { edits, reviews };
}
const relativePath = (s: string) =>
  !!s && !/^[a-z][a-z\d+.-]*:/i.test(s) && !s.startsWith("/");
/**
 * Keeps back each move that a planning risk covers, each move that breaks a
 * specifier Colint cannot rewrite, and each move to a place that stays
 * occupied. A test and its subject form one group, so a test never leaves its
 * subject behind and a subject never leaves its test behind. A kept-back move
 * can break other moves, so the check repeats.
 */
export function prepare(session: Graph, moves: Move[], risks: Risk[]) {
  const whole = risks.find((r) => !r.files.length);
  const skipped: Skip[] = [];
  const group = (m: Move) => m.subject ?? m.from;
  const hold = (list: Move[], held: Map<string, string>) => {
    const groups = new Set(
      list.filter((m) => held.has(m.from)).map((m) => group(m)),
    );
    for (const m of list)
      if (groups.has(group(m)))
        skipped.push({
          ...m,
          risk:
            held.get(m.from) ??
            (m.subject
              ? "The subject " + m.subject + " stays"
              : "Its test " +
                list.find((x) => x.subject === m.from && held.has(x.from))!
                  .from +
                " stays"),
        });
    return list.filter((m) => !groups.has(group(m)));
  };
  const planned = new Map<string, string>();
  for (const m of moves) {
    const risk = whole ?? risks.find((r) => r.files.includes(m.from));
    if (risk) planned.set(m.from, risk.message);
  }
  let applied = hold(moves, planned);
  for (;;) {
    const held = new Map<string, string>(),
      leaving = new Set(applied.map((m) => m.from));
    for (const m of applied)
      if (existsSync(absolute(session.p.root, m.to)) && !leaving.has(m.to))
        held.set(m.from, "The destination stays occupied");
    const result = rewrite(session, applied);
    for (const r of result.reviews)
      for (const f of r.holds)
        if (!held.has(f))
          held.set(
            f,
            "Cannot rewrite " +
              r.file +
              ":" +
              r.line +
              " " +
              r.spec +
              ". " +
              r.reason,
          );
    if (!applied.some((m) => held.has(m.from)))
      return { applied, skipped, ...result };
    applied = hold(applied, held);
  }
}
function git(root: string, args: string[]) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}
/** Writes the edits, then moves the files; Git keeps the history of tracked files. */
export function move(root: string, moves: Move[], edits: Edit[]) {
  const targets = new Set<string>();
  for (const m of moves) {
    if (!existsSync(absolute(root, m.from)))
      throw Error("Cannot move " + m.from + ". The file does not exist.");
    if (existsSync(absolute(root, m.to)) || targets.has(m.to))
      throw Error("Cannot move to " + m.to + ". The path is occupied.");
    targets.add(m.to);
  }
  const files = Map.groupBy(edits, (e) => e.file);
  for (const [file, list] of files) {
    const path = absolute(root, file);
    let source = readFileSync(path, "utf8");
    for (const e of list.toSorted((a, b) => b.range[0] - a.range[0])) {
      const quote = source[e.range[0]];
      source =
        source.slice(0, e.range[0]) +
        quote +
        e.next +
        quote +
        source.slice(e.range[1]);
    }
    writeFileSync(path, source);
  }
  let tracked = new Set<string>();
  if (attempt(() => git(root, ["rev-parse", "--is-inside-work-tree"]))) {
    const froms = moves.map((m) => m.from);
    for (let i = 0; i < froms.length; i += 500)
      for (const f of git(root, [
        "ls-files",
        "-z",
        "--full-name",
        "--",
        ...froms.slice(i, i + 500),
      ]).split("\0"))
        if (f) tracked.add(f);
    // `--full-name` gives paths from the top of the repository.
    const top = relative(
      git(root, ["rev-parse", "--show-toplevel"]).trim(),
      root,
    );
    if (top)
      tracked = new Set(
        [...tracked].filter((f) => inside(f, top)).map((f) => relative(top, f)),
      );
  }
  for (const m of moves) {
    mkdirSync(absolute(root, dirname(m.to)), { recursive: true });
    if (tracked.has(m.from)) git(root, ["mv", "--", m.from, m.to]);
    else renameSync(absolute(root, m.from), absolute(root, m.to));
  }
  for (const m of moves)
    for (let d = dirname(m.from); d !== "."; d = dirname(d)) {
      const path = absolute(root, d);
      if (!existsSync(path) || readdirSync(path).length) break;
      rmdirSync(path);
    }
}
/** Lists each import that does not reach the moved place of its old target. */
export function verify(before: Graph, after: Graph, moves: Move[]) {
  const moved = new Map(moves.map((m) => [m.from, m.to]));
  const at = (f: string) => moved.get(f) ?? f;
  const changed: Changed[] = [];
  for (const [file, edges] of before.sources) {
    const path = at(file),
      now = after.sources.get(path);
    edges.forEach((e, i) => {
      if (!e.to) return;
      const n = now?.[i],
        expected = at(e.to);
      if (n?.to !== expected)
        changed.push({
          path,
          line: n?.line ?? e.line,
          column: n?.column ?? e.column,
          spec: n?.spec ?? e.spec,
          expected,
          actual: n?.to,
        });
    });
    const refs = after.references.get(path) ?? [];
    (before.references.get(file) ?? []).forEach((r, i) => {
      if (r.kind !== "mock" || r.spec === undefined) return;
      const old = before.p.edge(file, r as Reference & { spec: string });
      const n = refs[i];
      if (!old.to || !n || n.spec === undefined) return;
      const expected = at(old.to),
        actual = after.p.edge(path, n as Reference & { spec: string }).to;
      if (actual !== expected)
        changed.push({
          path,
          line: n.line,
          column: n.column,
          spec: n.spec,
          expected,
          actual,
        });
    });
  }
  return changed;
}
