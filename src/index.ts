import { resolve, dirname, join, relative } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { loadPolicy, type Config } from "./config.ts";
import { Project, packageName, type Edge } from "./project.ts";
import { parse, type Parsed, type Reference } from "./source.ts";
import { cyclic } from "./cycles.ts";
import { analyze, type Finding, type Use } from "./analysis.ts";
import { rewrite, type Move, type Risk } from "./apply.ts";
import { subjects } from "./subjects.ts";
import { locate } from "./paths.ts";
export { defineConfig, type Config } from "./config.ts";
export type { Finding } from "./analysis.ts";
export type { Move, Risk } from "./apply.ts";
type Issue = {
  file: string;
  rule: "parse";
  message: string;
  line: number;
  column: number;
};
export type Cache = Map<string, { key: string; item: Parsed }>;
export type Report = {
  files: number;
  requests: number;
  local: number;
  external: number;
  unresolved: number;
  workspaces: number;
  findings: Finding[];
  concentration: { target: string; consumers: number; branches: number }[];
};
export class Session {
  p: Project;
  cache: Cache;
  issues: Issue[] = [];
  sources = new Map<string, Edge[]>();
  references = new Map<string, Reference[]>();
  policy: Set<string>;
  /** `policyFiles` lists the files that define `input`; edits to them need a new session. */
  constructor(
    root: string,
    input?: Config,
    cache: Cache = new Map(),
    policyFiles?: string[],
  ) {
    if (!input) ({ config: input, files: policyFiles } = loadPolicy(root));
    this.p = new Project(root, input);
    this.cache = cache;
    this.policy = new Set(
      (policyFiles ?? []).map((f) =>
        relative(this.p.root, locate(this.p.root, f)),
      ),
    );
    for (const file of this.p.files) this.commit(file, this.read(file));
  }
  private read(file: string, force = false) {
    const path = resolve(this.p.root, file);
    const info = statSync(path, { bigint: true });
    const key =
      info.mtimeNs + "-" + info.ctimeNs + "-" + info.ino + "-" + info.size;
    let entry = this.cache.get(file);
    if (force || entry?.key !== key) {
      entry = { key, item: parse(file, readFileSync(path, "utf8")) };
      this.cache.set(file, entry);
    }
    return {
      errors: entry.item.errors,
      references: entry.item.references,
      edges: entry.item.requests.map((r) => this.p.edge(file, r)),
    };
  }
  private commit(file: string, read: ReturnType<Session["read"]>) {
    for (const error of read.errors)
      this.issues.push({ rule: "parse", file, ...error });
    this.sources.set(file, read.edges);
    this.references.set(file, read.references);
  }
  update(paths: string[]) {
    const files = [...new Set(paths)];
    for (const file of files)
      if (!this.sources.has(file) || this.policy.has(file))
        throw Error(
          "Start a new session when the file inventory or configuration changes.",
        );
    // A failed read must leave the session as it was, so the batch commits only after all reads.
    const reads = files.map((file) => [file, this.read(file, true)] as const);
    const changed = new Set(files);
    this.issues = this.issues.filter((x) => !changed.has(x.file));
    for (const [file, read] of reads) this.commit(file, read);
    return this.check();
  }
  check() {
    return this.report(
      this.p.files,
      [...this.sources.values()].flat(),
      this.issues,
      this.uses(),
    );
  }
  private uses(): Use[] {
    return [...this.references].flatMap(([from, list]) =>
      list.flatMap((r) =>
        this.p.referenced(from, r).map((to) => ({
          from,
          to,
          line: r.line,
          column: r.column,
          spec: r.spec!,
        })),
      ),
    );
  }
  private report(
    files: string[],
    edges: Edge[],
    issues: Issue[],
    uses: Use[],
  ): Report {
    const imports = new Map<string, Set<string>>();
    let local = 0,
      external = 0;
    for (const e of edges) {
      if (e.external) {
        external++;
        continue;
      }
      if (!e.to) continue;
      local++;
      let users = imports.get(e.to);
      if (!users) imports.set(e.to, (users = new Set()));
      users.add(e.from);
    }
    const concentration = [...imports]
      .filter(([, users]) => users.size > 1)
      .map(([target, users]) => ({
        target,
        consumers: users.size,
        branches: new Set([...users].map(dirname)).size,
      }))
      .sort(
        (a, b) => b.consumers - a.consumers || a.target.localeCompare(b.target),
      );
    return {
      files: files.length,
      requests: edges.length,
      local,
      external,
      unresolved: edges.length - local - external,
      workspaces: this.p.workspaces.size,
      concentration,
      findings: analyze(this.p, files, edges, issues, uses),
    };
  }
  plan() {
    const p = this.p,
      edges = [...this.sources.values()].flat(),
      uses = this.uses();
    const before = this.check();
    let after = before,
      positions = new Map(p.files.map((f) => [f, f])),
      stable = false,
      rounds = 0;
    const risks = new Map<string, Risk>(),
      risk = (message: string, files: string[] = []) =>
        risks.set(message, { message, files });
    const history = new Set<string>();
    const occupied = new Set(p.paths);
    // Ignored files are absent from the inventory but still block a move on disk.
    const blocked = (to: string) => {
      if (occupied.has(to) || existsSync(resolve(p.root, to))) return true;
      for (let d = dirname(to); d !== "."; d = dirname(d)) {
        const path = resolve(p.root, d);
        if (
          occupied.has(d) ||
          (existsSync(path) && !statSync(path).isDirectory())
        )
          return true;
      }
      return false;
    };
    const reverse = new Map<string, string>();
    // Exceptions and disabled rules hide diagnostics, not the missing graph
    // information, so hazards come from the raw graph and parse issues.
    const suspect = new Set([
      ...cyclic(edges),
      ...edges.filter((e) => !e.external && !e.to).map((e) => e.from),
      ...this.issues.map((x) => x.file),
      ...before.findings
        .filter((f) => f.rule === "re-export")
        .map((f) => f.file),
    ]);
    const notes = new Map<string, string>();
    const tests = subjects(this);
    const companions = new Map<string, string[]>();
    for (const [test, subject] of tests)
      companions.set(subject, [...(companions.get(subject) ?? []), test]);
    const members = (id: string) => {
      const subject = tests.get(id) ?? id;
      return [subject, ...(companions.get(subject) ?? [])];
    };
    for (; rounds < 64; rounds++) {
      reverse.clear();
      for (const [original, file] of positions) reverse.set(file, original);
      const next = new Map(positions);
      const candidates = new Map<string, { id: string; note?: string }[]>();
      for (const finding of after.findings) {
        const to = finding.destination,
          from = finding.file,
          id = reverse.get(from);
        if (!to || !id) continue;
        if (
          suspect.has(id) ||
          p.owner(from) !== p.owner(to) ||
          p.generated(to) ||
          p.fixed(to) ||
          p.test(to) !== p.test(from)
        ) {
          risk(
            "Review the scope or fixed inputs of " +
              id +
              " before moving to " +
              to,
            [id],
          );
          continue;
        }
        if (reverse.has(to) || blocked(to)) {
          risk("Occupied destination " + to + " for " + id, [id]);
          continue;
        }
        if (!candidates.has(to)) candidates.set(to, []);
        candidates.get(to)!.push({ id, note: finding.note });
      }
      const chosen = new Map<string, string | undefined>();
      for (const [to, ids] of candidates) {
        if (ids.length !== 1) {
          risk(
            "Collision at " + to + " for " + ids.map((c) => c.id).join(", "),
            ids.map((c) => c.id),
          );
          continue;
        }
        next.set(ids[0].id, to);
        chosen.set(ids[0].id, ids[0].note);
      }
      const stay = (ids: string[]) => {
        for (const id of ids) next.set(id, positions.get(id)!);
      };
      // A test keeps its place relative to its subject, so a test folder
      // beside the subject moves with it.
      for (const [test, subject] of tests) {
        const at = next.get(subject)!;
        const to =
          at === subject
            ? test
            : join(dirname(at), relative(dirname(subject), test));
        if (to === positions.get(test)) continue;
        const group = [subject, test];
        if (
          suspect.has(test) ||
          p.owner(to) !== p.owner(test) ||
          p.generated(to) ||
          p.fixed(to) ||
          !p.test(to)
        ) {
          risk(
            "Review the scope or fixed inputs of " +
              test +
              " before moving it to " +
              to +
              " with " +
              subject,
            group,
          );
          stay(group);
        } else if (
          (reverse.has(to) && reverse.get(to) !== test) ||
          blocked(to) ||
          [...next].some(([id, at]) => at === to && id !== test)
        ) {
          risk(
            "Occupied destination " + to + " for " + test + " of " + subject,
            group,
          );
          stay(group);
        } else next.set(test, to);
      }
      // An extensionless specifier that reaches another file first after a
      // move changes what the code runs, so the planner proposes no such move.
      for (;;) {
        const moves: Move[] = [...next]
          .filter(([from, to]) => from !== to)
          .map(([from, to]) => ({ from, to }));
        const clashes = rewrite(this, moves).reviews.filter((r) => r.shadow);
        const fresh = (id: string) => next.get(id) !== positions.get(id);
        let held = false;
        for (const r of clashes) {
          const culprits = r.holds.some(fresh)
            ? r.holds.filter(fresh)
            : r.shadow!.involved.filter(fresh);
          for (const id of culprits) {
            risk(
              "Shadowed destination " +
                next.get(id) +
                " for " +
                id +
                ". At " +
                r.file +
                ":" +
                r.line +
                " " +
                r.spec +
                ": " +
                r.reason,
              members(id),
            );
            stay(members(id));
            held = true;
          }
        }
        if (!held) break;
      }
      let changed = false;
      for (const [id, to] of next)
        if (to !== positions.get(id)) {
          changed = true;
          const note = chosen.get(id);
          if (note) notes.set(id, note);
          else if (chosen.has(id)) notes.delete(id);
        }
      if (!changed) {
        stable = true;
        break;
      }
      const key = JSON.stringify([...next.values()]);
      if (history.has(key)) {
        risk("Repeated placement state. Review unresolved moves.");
        break;
      }
      history.add(key);
      positions = next;
      const mapped = edges.map((e) => ({
        ...e,
        from: positions.get(e.from)!,
        to: e.to ? (positions.get(e.to) ?? e.to) : undefined,
      }));
      after = this.report(
        [...positions.values()].sort(),
        mapped,
        this.issues.map((x) => ({ ...x, file: positions.get(x.file)! })),
        uses.map((u) => ({
          ...u,
          from: positions.get(u.from)!,
          to: positions.get(u.to) ?? u.to,
        })),
      );
    }
    if (!stable)
      risk("Simulation did not converge. Review the last proposed tree.");
    const alone = new Map<string, number>();
    for (const to of positions.values())
      alone.set(dirname(to), (alone.get(dirname(to)) ?? 0) + 1);
    const moves = [...positions]
      .filter(([from, to]) => from !== to)
      .map(([from, to]) => {
        const note = alone.get(dirname(to)) === 1 ? notes.get(from) : undefined,
          subject = tests.get(from);
        return {
          from,
          to,
          ...(note && { note }),
          ...(subject && { subject }),
        };
      });
    const updates = [];
    for (const e of edges) {
      const source = positions.get(e.from)!,
        target = e.to && (positions.get(e.to) ?? e.to);
      if (!target || !e.to || (source === e.from && target === e.to)) continue;
      if (
        e.spec.startsWith(".") &&
        relative(dirname(source), target) === relative(dirname(e.from), e.to)
      )
        continue;
      // Aliases and TypeScript paths resolve relative to the importing file, so
      // a moved source can lose them even when its target stays in place.
      if (
        !e.spec.startsWith(".") &&
        target === e.to &&
        (source === e.from || (!e.mapped && p.named.has(packageName(e.spec))))
      )
        continue;
      updates.push({
        file: e.from,
        line: e.line,
        spec: e.spec,
        source,
        target,
      });
    }
    return {
      before,
      after,
      moves,
      updates,
      stable,
      rounds,
      risks: [...risks.values()],
      tree: Object.fromEntries(positions),
      graph: edges
        .filter((e) => e.to)
        .map((e) => [e.from, e.to!, e.line] as const),
    };
  }
}
export function check(root: string, input?: Config) {
  return new Session(root, input).check();
}
export function plan(root: string, input?: Config) {
  return new Session(root, input).plan();
}
export type Plan = ReturnType<typeof plan>;
