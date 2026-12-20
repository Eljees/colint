import { dirname, basename, join } from "node:path";
export const inside = (file: string, dir: string) =>
  dir === "." || file === dir || file.startsWith(dir + "/");
export function ancestor(a: string, b: string) {
  while (!inside(b, a)) a = dirname(a);
  return a;
}
type Policy = {
  sharedDirectories: string[];
  ancestorImports?: string;
  descendantImports?: string;
};
export function visible(from: string, to: string, policy: Policy) {
  const d = dirname(from),
    t = dirname(to);
  if (d === t) return true;
  if (inside(t, d)) return policy.descendantImports !== "deny";
  if (inside(d, t) && policy.ancestorImports === "allow") return true;
  const common = ancestor(d, t);
  const branch = t.slice(common === "." ? 0 : common.length + 1).split("/")[0];
  return t !== common && policy.sharedDirectories.includes(branch);
}
export function home(
  file: string,
  users: string[],
  policy: Policy,
  sees = (user: string) => visible(user, file, policy),
) {
  if (!users.length) return;
  const current = dirname(file),
    dirs = users.map((f) => dirname(f)),
    common = dirs.reduce(ancestor);
  const names = policy.sharedDirectories;
  const share =
    dirs.some((d) => d !== common) && policy.ancestorImports !== "allow";
  const dest = join(common, share ? names[0] : "", basename(file));
  if (dest === file) return;
  const parts = current.split("/");
  const idx = parts.findIndex(
    (part, i) =>
      names.includes(part) && !inside(common, parts.slice(0, i + 1).join("/")),
  );
  if (idx >= 0) {
    const scope = parts.slice(0, idx).join("/") || ".";
    if (scope === common && share) return;
    if (inside(common, scope))
      return { rule: "unnecessary-sharing" as const, destination: dest };
  }
  if (
    (inside(common, current) && common !== current) ||
    users.some((f) => !sees(f))
  )
    return { rule: "placement" as const, destination: dest };
}
