import { parseSync } from "oxc-parser";
export type Request = {
  spec: string;
  line: number;
  column: number;
  names?: string[];
  forward?: Record<string, string>;
  dynamic?: boolean;
  require?: boolean;
  typeOnly?: boolean;
};
export type Parsed = { requests: Request[]; errors: string[] };
export function literal(n: any): string | undefined {
  if (n?.type === "Literal" && typeof n.value === "string") return n.value;
  if (n?.type === "TemplateLiteral" && !n.expressions.length)
    return n.quasis[0].value.cooked;
  if (n?.type === "BinaryExpression" && n.operator === "+") {
    const a = literal(n.left),
      b = literal(n.right);
    if (a !== undefined && b !== undefined) return a + b;
  }
}
export function callArgument(n: any) {
  const c = n.callee;
  if (
    c?.name === "require" ||
    (c?.object?.name === "require" && c.property?.name === "resolve")
  )
    return n.arguments[0];
}
export function parse(file: string, source: string): Parsed {
  const p = parseSync(file, source);
  const requests: Request[] = [];
  const offsets = new Map<number, Request>();
  const starts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1))
    starts.push(i + 1);
  function add(start: number, spec?: string) {
    const known = offsets.get(start);
    if (known) return known;
    let lo = 0,
      hi = starts.length;
    while (lo + 1 < hi) {
      const m = (lo + hi) >> 1;
      if (starts[m] <= start) lo = m;
      else hi = m;
    }
    const r: Request = {
      spec: spec ?? "<computed>",
      line: lo + 1,
      column: start - starts[lo] + 1,
    };
    if (spec === undefined) r.dynamic = true;
    requests.push(r);
    offsets.set(start, r);
    return r;
  }
  for (const item of p.module.staticImports) {
    const r = add(item.moduleRequest.start, item.moduleRequest.value);
    r.names = item.entries.map(
      (e) =>
        e.importName.name ??
        (e.importName.kind === "Default" ? "default" : "*"),
    );
    if (item.entries.length && item.entries.every((e) => e.isType))
      r.typeOnly = true;
  }
  for (const item of p.module.staticExports)
    for (const e of item.entries) {
      if (!e.moduleRequest) continue;
      const first = !offsets.has(e.moduleRequest.start);
      const r = add(e.moduleRequest.start, e.moduleRequest.value);
      if (first && e.isType) r.typeOnly = true;
      if (!e.isType) delete r.typeOnly;
      const original = e.importName.name ?? "*";
      (r.forward ??= Object.create(null))[e.exportName.name ?? "*"] = original;
      if (!r.names?.includes(original)) (r.names ??= []).push(original);
    }
  if (
    p.module.dynamicImports.length ||
    /\brequire\b|\bimport\s*(?:\(|\/)/.test(source)
  ) {
    function visit(n: any) {
      if (!n || typeof n !== "object") return;
      if (n.type === "ImportExpression") add(n.source.start, literal(n.source));
      if (n.type === "TSImportType")
        add(n.source.start, literal(n.source)).typeOnly = true;
      if (n.type === "TSExternalModuleReference")
        add(n.expression.start, literal(n.expression)).require = true;
      if (n.type === "CallExpression") {
        const a = callArgument(n);
        if (a) add(a.start, literal(a)).require = true;
      }
      for (const k in n) if (typeof n[k] === "object") visit(n[k]);
    }
    visit(p.program);
  }
  return { requests, errors: p.errors.map((e) => e.message) };
}
