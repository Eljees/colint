import { basename, dirname, join } from "node:path";
import { cycles } from "./cycles.ts";
import { createHash } from "node:crypto";
import { matches, ruleFor, type Rule } from "./config.ts";
import { type Edge, type Naming, Project, group } from "./project.ts";
import { visible, home, inside } from "./visibility.ts";
export type Finding = {
  rule: Rule;
  file: string;
  line: number;
  column: number;
  target?: string;
  message: string;
  destination?: string;
  /** Why the destination is a new folder for this file only. */
  note?: string;
  consumers?: string[];
  cycle?: string[];
  override?: { index: number; name?: string; files: string[]; rule: Rule };
  id: string;
  workspace: string;
};
type Data = Omit<Finding, "id" | "workspace" | "line" | "column"> & {
  line?: number;
  column?: number;
};
export class Diagnostics {
  p: Project;
  findings: Finding[] = [];
  used = new Set<number>();
  hidden = new Set<string>();
  ids = new Map<string, number>();
  constructor(p: Project) {
    this.p = p;
  }
  add(data: Data, spec?: string) {
    const { file, rule, target } = data;
    const decision = ruleFor(rule, file, this.p.cfg, target, spec);
    if (decision.state === "off") {
      if (decision.override !== undefined)
        this.hidden.add(decision.override + "\0" + rule);
      return false;
    }
    if (this.exempt(rule, file, target, spec)) return false;
    // Only stale overrides add the last parts, so the IDs of other findings stay stable.
    const key = [
      rule,
      file,
      target ?? "",
      data.destination ?? "",
      ...(data.override
        ? [
            data.override.name ?? data.override.files.join("\0"),
            data.override.rule,
          ]
        : []),
    ].join("\0");
    const n = this.ids.get(key) ?? 0;
    this.ids.set(key, n + 1);
    const id = createHash("sha256")
      .update(key + "\0" + n)
      .digest("hex")
      .slice(0, 16);
    this.findings.push({
      id,
      line: 1,
      column: 1,
      workspace: this.p.owner(file).dir,
      ...data,
    });
    return true;
  }
  exempt(rule: Rule, file: string, target?: string, spec?: string) {
    const idx = this.p.cfg.exceptions?.findIndex(
      (x) =>
        x.rule === rule &&
        matches(file, [x.from]) &&
        (matches(target ?? file, [x.to]) || (!!spec && matches(spec, [x.to]))),
    );
    if (idx === undefined || idx < 0) return false;
    this.used.add(idx);
    return true;
  }
  development({ from: file, to: target, line, column, spec }: Use) {
    if (this.p.dev(file) || !this.p.dev(target)) return;
    this.add(
      {
        file,
        target,
        line,
        column,
        rule: "development-import",
        message:
          "Production code imports a test or development file. Move the code that production needs to a production module.",
      },
      spec,
    );
  }
  edge(e: Edge) {
    if (e.external) return;
    const { from: file, to, line, column, spec } = e;
    const report = (data: Data) => this.add(data, spec);
    const at = { file, target: to ?? spec, line, column };
    const p = this.p,
      source = p.owner(file),
      dest = e.workspace,
      cfg = p.cfg;
    const layer = group(file, cfg.layers),
      other = to ? group(to, cfg.layers) : undefined;
    if (
      layer &&
      other &&
      layer !== other &&
      cfg.layerImports?.[layer] &&
      !cfg.layerImports[layer].includes(other)
    )
      report({
        ...at,
        rule: "layer",
        message:
          layer +
          " cannot depend on " +
          other +
          ". Move shared code to a permitted layer.",
      });
    if (dest && dest !== source) {
      const role = source.role,
        otherRole = dest.role;
      const isolated =
        !!otherRole &&
        (cfg.applications ?? ["applications"]).includes(otherRole) &&
        report({
          ...at,
          rule: "application-isolation",
          message:
            "Extract reusable code from application " +
            dest.name +
            " into a library.",
        });
      if (
        !isolated &&
        role &&
        otherRole &&
        cfg.boundaries?.[role] &&
        !cfg.boundaries[role].includes(otherRole)
      ) {
        report({
          ...at,
          rule: "layer",
          message:
            role +
            " cannot depend on " +
            otherRole +
            ". Check workspace roles.",
        });
      }
      const a = source.pkg;
      if (
        ![
          a.dependencies,
          a.peerDependencies,
          a.optionalDependencies,
          p.dev(file) ? a.devDependencies : undefined,
        ].some((m) => m && Object.hasOwn(m, dest.name))
      )
        report({
          ...at,
          rule: "dependency",
          message:
            "Declare " +
            dest.name +
            " in the consuming manifest if the boundary permits it.",
        });
      if (!e.public)
        report({
          ...at,
          rule: "public-api",
          message: "Use a declared public export of " + dest.name + ".",
        });
    }
    if (!to && dest && e.public === false) {
      if (dest === source)
        report({
          ...at,
          rule: "public-api",
          message: "The self reference names a private path.",
        });
      return;
    }
    if (!to) {
      report({
        ...at,
        rule: "unresolved",
        message:
          "Cannot determine the local target of " +
          spec +
          ". Check the import path or configure a resolver.",
      });
      return;
    }
    this.development({ from: file, to, line, column, spec });
    // A generator, not the team, chooses where a generated file lives.
    if (
      this.p.owner(file) === this.p.owner(to) &&
      !this.p.generated(to) &&
      !visible(file, to, this.p.colocation(file))
    )
      report({
        ...at,
        rule: "directory-visibility",
        message:
          "This dependency is outside the visible scope. Place common code in the nearest shared directory.",
      });
  }
}
/** A file that names a different file outside the module graph. */
export type Use = {
  from: string;
  to: string;
  line: number;
  column: number;
  spec: string;
};
export function analyze(
  p: Project,
  files: string[],
  edges: Edge[],
  issues: Data[] = [],
  references: Use[] = [],
) {
  const d = new Diagnostics(p);
  const used = new Set<string>();
  const inbound = new Map<string, Set<string>>();
  for (const file of p.broad)
    d.add({
      file,
      rule: "broad-export",
      message:
        "Replace the unrestricted wildcard with named or scoped exports.",
    });
  for (const issue of issues) d.add(issue);
  // A test does not prove that production needs a module.
  const counts = ({ from, to }: Pick<Use, "from" | "to">) =>
    !p.dev(from) || p.dev(to);
  const outgoing = new Map<string, Set<string>>();
  for (const e of edges) {
    d.edge(e);
    if (!e.to) continue;
    let targets = outgoing.get(e.from);
    if (!targets) outgoing.set(e.from, (targets = new Set()));
    targets.add(e.to);
    if (!counts({ from: e.from, to: e.to })) continue;
    used.add(e.to);
    if (p.owner(e.from) !== p.owner(e.to)) continue;
    let list = inbound.get(e.to);
    if (!list) inbound.set(e.to, (list = new Set()));
    list.add(e.from);
  }
  for (const r of references) {
    d.development(r);
    if (counts(r)) used.add(r.to);
  }
  // The planner moves one level of consumers per round, so a module whose
  // consumers all move into one folder follows them in a later round and the
  // folder does not stay with one module.
  const followed = new Map<string, string>();
  const follow = (file: string, seen = new Set<string>()): string => {
    const known = moved.get(file) ?? followed.get(file);
    if (known) return known;
    const consumers = [...(inbound.get(file) ?? [])];
    if (p.fixed(file) || !consumers.length || seen.has(file)) return file;
    seen.add(file);
    const dirs = new Set(consumers.map((c) => dirname(follow(c, seen))));
    const [dir] = dirs;
    const to =
      dirs.size === 1 && dir !== dirname(file) && p.tree(dir)
        ? join(dir, basename(file))
        : file;
    followed.set(file, to);
    return to;
  };
  const proposals: {
    file: string;
    consumers: string[];
    names: string[];
    naming: Naming;
    move: NonNullable<ReturnType<typeof home>>;
    place: () => ReturnType<typeof home>;
  }[] = [];
  // The folders of the consumer routes include the moves of this round, so a
  // route folder that the round creates also takes the lone modules.
  const moved = new Map<string, string>(),
    rank = new Map<string, number>();
  const propose = (file: string, consumers: string[]) => {
    const names = [
      ...new Set(
        [...consumers, file].flatMap(
          (c) => p.settings(c).colocation.sharedDirectories,
        ),
      ),
    ];
    const naming: Naming = {
      used: (dir: string) =>
        routeFolder(p, dir, consumers, outgoing, names, moved, rank),
    };
    const place = () =>
      home(
        file,
        consumers,
        {
          places: (dir: string) => p.places(file, dir, names, naming),
          shared: (dir: string) => p.shared(dir, names),
        },
        (c, target) => visible(c, target, p.colocation(c)),
      );
    const move = place();
    return move && { file, consumers, names, naming, move, place };
  };
  for (const file of files) {
    if (p.fixed(file)) continue;
    const consumers = [...(inbound.get(file) ?? [])].sort();
    if (!used.has(file) && !p.toolEntry(file))
      d.add({
        file,
        rule: "orphan",
        message: p.dev(file)
          ? "No file uses this test or development file. Check for an entry point or remove unused code."
          : "No production consumer. Check for an entry point or remove unused code.",
      });
    let proposal = propose(file, consumers);
    // Tests can share a module with production, but they cannot pull it out of
    // the place that production gives it.
    const production = consumers.filter((c) => !p.dev(c));
    if (proposal && production.length && production.length < consumers.length) {
      inbound.set(file, new Set(production));
      proposal = propose(file, production);
    }
    if (proposal) proposals.push(proposal);
  }
  for (const x of proposals) moved.set(x.file, x.move.destination);
  const modules = new Map<string, number>();
  for (const file of files)
    for (let d = dirname(follow(file)); d !== "."; d = dirname(d))
      modules.set(d, (modules.get(d) ?? 0) + 1);
  // A new folder for one module tells little, so that module joins the
  // folder of its consumer route when one is visible to all consumers.
  const alone = (x: (typeof proposals)[number]) => {
    const folder = dirname(x.move.destination),
      tree = p.tree(folder);
    return (
      !!tree &&
      modules.get(folder) === 1 &&
      dirname(x.file) !== folder &&
      basename(folder).startsWith(tree.prefix) &&
      !p.shared(folder, x.names)
    );
  };
  // A folder with modules tells more than a new folder, and a feature name
  // tells more than the name of one file, so the lone modules of one route
  // all pick the same folder.
  for (const x of proposals) {
    const folder = dirname(x.move.destination);
    rank.set(
      folder,
      Math.max(
        rank.get(folder) ?? 0,
        !alone(x)
          ? 2
          : p.folder(x.file, dirname(folder), x.names).from === "feature"
            ? 1
            : 0,
      ),
    );
  }
  for (const file of files)
    if (!moved.has(file))
      for (let d = dirname(file); d !== "."; d = dirname(d)) rank.set(d, 2);
  const lone = proposals.filter(alone);
  for (const x of lone) {
    x.naming.alone = true;
    x.move = x.place() ?? x.move;
  }
  const final = new Map<string, number>();
  for (const x of proposals)
    final.set(
      dirname(x.move.destination),
      (final.get(dirname(x.move.destination)) ?? 0) + 1,
    );
  for (const x of proposals) {
    const note =
      lone.includes(x) && final.get(dirname(x.move.destination)) === 1
        ? explain(p, x.file, x.move.destination, x.names, x.naming)
        : undefined;
    d.add({
      file: x.file,
      consumers: x.consumers,
      ...x.move,
      ...(note && { note }),
      message:
        "Place the file in the narrowest scope required by its consumers." +
        (note ? " " + note : ""),
    });
  }
  for (const workspace of [false, true])
    for (const c of cycles(p, edges, workspace, (a, b) =>
      workspace
        ? d.exempt("workspace-cycle", join(a, "package.json"), b)
        : d.exempt("cycle", a, b),
    ))
      d.add(c);
  forwarded(d, edges);
  for (const [i, e] of (p.cfg.exceptions ?? []).entries())
    if (!d.used.has(i))
      d.add({
        rule: "unused-exception",
        file: e.from,
        target: e.to,
        message:
          "Remove unused exception for " + e.rule + " (" + e.reason + ").",
      });
  // An override that turns off unused-override can only hide the findings of
  // this rule, so those overrides are judged after all others.
  for (const last of [false, true])
    for (const [index, o] of (p.cfg.overrides ?? []).entries())
      for (const [rule, value] of Object.entries(o.rules ?? {}) as [
        Rule,
        string,
      ][])
        if (
          value === "off" &&
          (rule === "unused-override") === last &&
          !d.hidden.has(index + "\0" + rule)
        )
          d.add({
            rule: "unused-override",
            file: o.files[0],
            override: { index, name: o.name, files: o.files, rule },
            message:
              "Remove " +
              rule +
              " from overrides[" +
              index +
              "]" +
              (o.name ? " " + o.name : "") +
              " (" +
              o.files.join(", ") +
              "). It hides no finding.",
          });
  return d.findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.id.localeCompare(b.id),
  );
}

// A module joins the folder that its consumer routes already import the most,
// so the modules of one route stay in one place.
function explain(
  p: Project,
  file: string,
  destination: string,
  names: string[],
  naming: Naming,
) {
  const folder = dirname(destination),
    dir = dirname(folder),
    route = naming.used(dir);
  const reason =
    route && join(dir, p.tree(dir)!.prefix + route) !== folder
      ? "its consumers cannot all see the folder " +
        join(dir, p.tree(dir)!.prefix + route) +
        " of a consumer route."
      : "no consumer route in " + dir + " uses another prefixed folder.";
  const after =
    p.folder(file, dir, names).from === "feature"
      ? "the current folder of the file, because "
      : "the file, because the file has no feature folder and ";
  return (
    "The new folder " +
    folder +
    " holds only this file. Colint names it after " +
    after +
    reason
  );
}

function routeFolder(
  p: Project,
  dir: string,
  consumers: string[],
  outgoing: Map<string, Set<string>>,
  names: string[],
  moved: Map<string, string>,
  rank: Map<string, number>,
) {
  const tree = p.tree(dir);
  if (!tree || dir === ".") return;
  const counts = new Map<string, number>();
  for (const c of consumers) {
    if (dirname(c) !== dir || !p.route(c)) continue;
    for (const target of outgoing.get(c) ?? []) {
      const t = moved.get(target) ?? target;
      if (!inside(t, dir)) continue;
      const parts = t.slice(dir.length + 1).split("/");
      if (
        parts.length > 1 &&
        parts[0].startsWith(tree.prefix) &&
        !p.shared(join(dir, parts[0]), names)
      )
        counts.set(parts[0], (counts.get(parts[0]) ?? 0) + 1);
    }
  }
  const score = (name: string) => rank.get(join(dir, name)) ?? 2;
  const best = [...counts].sort(
    (a, b) =>
      score(b[0]) - score(a[0]) || b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0];
  return best?.[0].slice(tree.prefix.length);
}

function forwarded(d: Diagnostics, edges: Edge[]) {
  const forwards = new Map<
    string,
    Map<string, { target: string; name: string }>
  >();
  for (const e of edges) {
    if (!e.forward || !e.to) continue;
    let map = forwards.get(e.from);
    if (!map) forwards.set(e.from, (map = new Map()));
    for (const [name, original] of Object.entries(e.forward))
      if (name !== "*" && original !== "*")
        map.set(name, { target: e.to, name: original });
  }
  const p = d.p;
  for (const e of edges) {
    if (!e.to || !forwards.has(e.to) || p.owner(e.from) !== p.owner(e.to))
      continue;
    for (const imported of e.names ?? []) {
      let name = imported,
        current = e.to;
      const seen = new Set<string>();
      while (!seen.has(current + "\0" + name)) {
        seen.add(current + "\0" + name);
        const hop = forwards.get(current)?.get(name);
        if (!hop || p.owner(hop.target) !== p.owner(e.from)) break;
        name = hop.name;
        current = hop.target;
        const layer = group(e.from, p.cfg.layers),
          other = group(current, p.cfg.layers);
        if (
          !visible(e.from, current, p.colocation(e.from)) ||
          (layer &&
            other &&
            layer !== other &&
            p.cfg.layerImports?.[layer] &&
            !p.cfg.layerImports[layer].includes(other))
        ) {
          const reported = d.add({
            rule: "re-export",
            file: e.from,
            target: current,
            line: e.line,
            column: e.column,
            message:
              imported +
              " is forwarded through " +
              e.to +
              " from a restricted module. Extract a permitted contract.",
          });
          if (reported) break;
        }
      }
    }
  }
}
