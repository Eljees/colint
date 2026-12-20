import { join } from "node:path";
import type { Edge, Project } from "./project.ts";
export function cycles(p: Project, edges: Edge[], workspace: boolean) {
  const adj = new Map<string, Set<string>>();
  function add(a: string, b: string) {
    let set = adj.get(a);
    if (!set) adj.set(a, (set = new Set()));
    set.add(b);
  }
  if (workspace)
    for (const w of p.workspaces.values()) {
      const m = w.pkg;
      for (const name of Object.keys({
        ...m.dependencies,
        ...m.devDependencies,
        ...m.peerDependencies,
        ...m.optionalDependencies,
      })) {
        const dep = p.named.get(name);
        if (dep) add(w.dir, dep.dir);
      }
    }
  for (const e of edges) {
    if (!workspace && e.to) add(e.from, e.to);
    if (workspace && e.workspace && p.owner(e.from) !== e.workspace)
      add(p.owner(e.from).dir, e.workspace.dir);
  }
  const found: string[][] = [];
  const visited = new Set<string>();
  const active = new Map<string, number>();
  const stack: { at: string; iter: SetIterator<string> }[] = [];
  function enter(at: string) {
    visited.add(at);
    active.set(at, stack.length);
    stack.push({ at, iter: (adj.get(at) ?? new Set<string>()).values() });
  }
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    enter(start);
    while (stack.length) {
      const cur = stack.at(-1)!,
        next = cur.iter.next();
      if (next.done) {
        active.delete(cur.at);
        stack.pop();
        continue;
      }
      const target = next.value,
        back = active.get(target);
      if (back !== undefined)
        found.push([...stack.slice(back).map((it) => it.at), target]);
      else if (!visited.has(target)) enter(target);
    }
  }
  return found.map((cycle) => ({
    rule: workspace ? ("workspace-cycle" as const) : ("cycle" as const),
    cycle,
    file: workspace ? join(cycle[0], "package.json") : cycle[0],
    target: cycle[1],
    message: "Break the cycle by extracting the common dependency.",
  }));
}
