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
export type ParseError = { message: string; line: number; column: number };
export type Parsed = { requests: Request[]; errors: ParseError[] };
const erased = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
]);
const bare = (n: any): any => (erased.has(n?.type) ? bare(n.expression) : n);
export function literal(node: any): string | undefined {
  const n = bare(node);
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
  const c = bare(n.callee);
  if (
    c?.name === "require" ||
    (bare(c?.object)?.name === "require" &&
      (c.computed ? literal(c.property) : c.property?.name) === "resolve")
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
  function position(start: number) {
    let lo = 0,
      hi = starts.length;
    while (lo + 1 < hi) {
      const m = (lo + hi) >> 1;
      if (starts[m] <= start) lo = m;
      else hi = m;
    }
    return { line: lo + 1, column: start - starts[lo] + 1 };
  }
  function add(start: number, spec?: string) {
    const known = offsets.get(start);
    if (known) return known;
    const r: Request = { spec: spec ?? "<computed>", ...position(start) };
    if (spec === undefined) r.dynamic = true;
    requests.push(r);
    offsets.set(start, r);
    return r;
  }
  // TypeScript emits require calls for static imports in CommonJS sources.
  const commonjs = /\.c[jt]sx?$/.test(file);
  for (const item of p.module.staticImports) {
    const r = add(item.moduleRequest.start, item.moduleRequest.value);
    r.names = item.entries.map(
      (e) =>
        e.importName.name ??
        (e.importName.kind === "Default" ? "default" : "*"),
    );
    if (item.entries.length && item.entries.every((e) => e.isType))
      r.typeOnly = true;
    if (commonjs) r.require = true;
  }
  for (const item of p.module.staticExports)
    for (const e of item.entries) {
      if (!e.moduleRequest) continue;
      const first = !offsets.has(e.moduleRequest.start);
      const r = add(e.moduleRequest.start, e.moduleRequest.value);
      if (first && e.isType) r.typeOnly = true;
      if (!e.isType) delete r.typeOnly;
      if (commonjs) r.require = true;
      const original = e.importName.name ?? "*";
      (r.forward ??= Object.create(null))[e.exportName.name ?? "*"] = original;
      if (!r.names?.includes(original)) (r.names ??= []).push(original);
    }
  // Empty import and export lists have no module record entries.
  for (const n of p.program.body as any[]) {
    if (n.type === "ImportDeclaration" && n.importKind === "type")
      offsets.get(n.source.start)!.typeOnly = true;
    if (
      n.type === "ExportNamedDeclaration" &&
      n.source &&
      !offsets.has(n.source.start)
    ) {
      const r = add(n.source.start, literal(n.source));
      if (n.exportKind === "type") r.typeOnly = true;
      if (commonjs) r.require = true;
    }
  }
  if (
    p.module.dynamicImports.length ||
    /\brequire\b|\bimport\s*(?:\(|\/)/.test(source)
  ) {
    function visit(n: any) {
      if (!n || typeof n !== "object") return;
      if (
        n.type === "TSImportEqualsDeclaration" &&
        n.moduleReference?.type === "TSExternalModuleReference"
      ) {
        const r = add(
          n.moduleReference.expression.start,
          literal(n.moduleReference.expression),
        );
        if (n.importKind === "type") r.typeOnly = true;
      }
      if (n.type === "ImportExpression") add(n.source.start, literal(n.source));
      if (n.type === "TSImportType") {
        const r = add(n.source.start, literal(n.source));
        r.typeOnly = true;
        // A type query follows the resolution mode of the file that contains it.
        if (commonjs) r.require = true;
      }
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
  return {
    requests,
    errors: p.errors.map((e) => ({
      message: e.message,
      ...position(e.labels?.[0]?.start ?? 0),
    })),
  };
}
