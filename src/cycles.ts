import { join } from "node:path";
import type { Edge, Project } from "./project.ts";
export function cycles(
  p: Project,
  edges: Edge[],
  workspace: boolean,
  exempt: (from: string, to: string) => boolean = () => false,
) {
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
  // A witness that crosses an excepted edge hides other cycles in the same
  // component, so excepted edges leave the graph before the witness search.
  for (const component of components(adj)) {
    const set = new Set(component);
    for (const a of component)
      for (const b of [...(adj.get(a) ?? [])])
        if (set.has(b) && exempt(a, b)) adj.get(a)!.delete(b);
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

export function cyclic(edges: Edge[]) {
  const adj = new Map<string, Set<string>>();
  for (const e of edges)
    if (e.to) {
      let set = adj.get(e.from);
      if (!set) adj.set(e.from, (set = new Set()));
      set.add(e.to);
    }
  return new Set(components(adj).flat());
}

function components(graph: Map<string, Set<string>>) {
  const adj = new Map([...graph].map(([k, v]) => [k, [...v]]));
  const index = new Map<string, number>(),
    low = new Map<string, number>(),
    onStack = new Set<string>(),
    stack: string[] = [],
    found: string[][] = [];
  for (const start of adj.keys()) {
    if (index.has(start)) continue;
    const work: { at: string; next: number }[] = [];
    const enter = (at: string) => {
      index.set(at, index.size);
      low.set(at, index.get(at)!);
      stack.push(at);
      onStack.add(at);
      work.push({ at, next: 0 });
    };
    enter(start);
    while (work.length) {
      const top = work.at(-1)!,
        out = adj.get(top.at) ?? [];
      if (top.next < out.length) {
        const to = out[top.next++];
        if (!index.has(to)) enter(to);
        else if (onStack.has(to))
          low.set(top.at, Math.min(low.get(top.at)!, index.get(to)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work.at(-1)!.at;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.at)!));
      }
      if (low.get(top.at) !== index.get(top.at)) continue;
      const component: string[] = [];
      let v: string;
      do {
        v = stack.pop()!;
        onStack.delete(v);
        component.push(v);
      } while (v !== top.at);
      if (component.length > 1 || out.includes(top.at)) found.push(component);
    }
  }
  return found;
}
