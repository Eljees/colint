import { basename, dirname, join } from "node:path";
import type { Graph } from "./apply.ts";
import { inside } from "./visibility.ts";
const stem = (file: string) => basename(file).replace(/\.[^.]*$/, "");
const testStem = (file: string) => stem(file).replace(/\.(?:test|spec)$/, "");
/**
 * Maps each test to the one module that it tests. A test that leaves its
 * subject behind is no longer colocated, so the planner moves the two as one
 * group. A test pairs with the module of its name, such as `x.test.ts` with
 * `x.ts`. Without such a module, it pairs with the only production module of
 * its workspace that it imports or mocks; a data file such as JSON is no
 * module and the planner never moves it. Only a test beside its subject, or
 * below it in a test folder, pairs: a test in a separate test tree keeps the
 * layout of that tree. A test that another file imports is a helper of other
 * tests and stays with them.
 */
export function subjects({ p, sources, references }: Graph) {
  const imported = new Set<string>();
  for (const [from, edges] of sources)
    for (const e of edges) if (e.to && e.to !== from) imported.add(e.to);
  const named = new Map<string, string[]>();
  for (const f of p.files)
    if (!p.test(f)) {
      const key = join(dirname(f), stem(f));
      named.set(key, [...(named.get(key) ?? []), f]);
    }
  const pairs = new Map<string, string>();
  for (const [test, edges] of sources) {
    if (!p.test(test) || imported.has(test)) continue;
    const mocks = (references.get(test) ?? []).flatMap((r) =>
      r.kind === "mock" && r.spec !== undefined
        ? [p.edge(test, { spec: r.spec, line: r.line, column: r.column }).to]
        : [],
    );
    const targets = new Set(
      [...edges.map((e) => e.to), ...mocks].filter(
        (t): t is string =>
          !!t && sources.has(t) && !p.test(t) && p.owner(t) === p.owner(test),
      ),
    );
    const near = (s: string) => inside(dirname(test), dirname(s));
    const candidates = (dir: string) => {
      const list = named.get(join(dir, testStem(test))) ?? [];
      const used = list.filter((f) => targets.has(f));
      return list.length > 1 ? used : list;
    };
    // A file in a test folder is a test because of the folder, so the module
    // of its name sits in a parent folder.
    let dir = dirname(test),
      found = candidates(dir);
    while (!found.length && dir !== "." && p.test(join(dir, "index.ts"))) {
      dir = dirname(dir);
      found = candidates(dir);
    }
    const subject =
      found.length === 1
        ? found[0]
        : !found.length && targets.size === 1
          ? [...targets][0]
          : undefined;
    if (subject && near(subject)) pairs.set(test, subject);
  }
  return pairs;
}
