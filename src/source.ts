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
  /** Source span of a plain string specifier, quotes included; only such specifiers can be rewritten. */
  range?: [number, number];
};
/**
 * A path that a test runner or bundler reads from source text, outside the
 * module graph: mock APIs, `new URL(path, import.meta.url)` and `import.meta.glob`.
 */
export type Reference = {
  kind: "mock" | "url" | "glob";
  spec?: string;
  /** The negated patterns of the same `import.meta.glob` call. They filter all its patterns. */
  except?: string[];
  line: number;
  column: number;
  range?: [number, number];
};
export type ParseError = { message: string; line: number; column: number };
export type Parsed = {
  requests: Request[];
  references: Reference[];
  errors: ParseError[];
};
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
const meta = (n: any, name: string) =>
  n?.type === "MemberExpression" &&
  !n.computed &&
  n.property?.name === name &&
  n.object?.type === "MetaProperty" &&
  n.object.meta?.name === "import";
/** The specifier node of `require`, `require.resolve` and `import.meta.resolve`. */
export function callRequest(
  n: any,
): { node: any; require: boolean } | undefined {
  const c = bare(n.callee);
  const node = n.arguments[0];
  if (!node) return;
  if (meta(c, "resolve")) return { node, require: false };
  if (
    c?.name === "require" ||
    (bare(c?.object)?.name === "require" &&
      (c.computed ? literal(c.property) : c.property?.name) === "resolve")
  )
    return { node, require: true };
}
const key = (n: any) => n?.name ?? n?.value;
/** TypeScript lets a type import choose its resolution mode; `undefined` keeps the file default. */
export function resolutionMode(attributes?: any[]) {
  const mode = attributes?.find((a) => key(a.key) === "resolution-mode")?.value
    ?.value;
  if (mode === "require") return true;
  if (mode === "import") return false;
}
export function importTypeMode(n: any) {
  const options = n.options?.properties?.find((p: any) => key(p.key) === "with")
    ?.value?.properties;
  return resolutionMode(options);
}
const exportedName = (n: any) => key(n) ?? "*";
function span(node: any): [number, number] | undefined {
  const n = bare(node);
  if (
    (n?.type === "Literal" && typeof n.value === "string") ||
    (n?.type === "TemplateLiteral" && !n.expressions.length)
  )
    return [n.start, n.end];
}
const mocks = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importActual",
  "importMock",
  "requireActual",
  "requireMock",
  "createMockFromModule",
]);
const runner = (c: any) =>
  c?.type === "MemberExpression" &&
  !c.computed &&
  ["vi", "jest"].includes(bare(c.object)?.name) &&
  mocks.has(c.property?.name);
/** The path nodes of `new URL(path, import.meta.url)` and `import.meta.glob`. */
export function assets(n: any):
  | {
      kind: "url" | "glob";
      nodes: any[];
      except?: string[];
    }
  | undefined {
  const c = bare(n.callee);
  if (n.type === "NewExpression")
    return c?.name === "URL" && meta(bare(n.arguments[1]), "url")
      ? { kind: "url", nodes: [n.arguments[0]] }
      : undefined;
  if (n.type !== "CallExpression" || !meta(c, "glob")) return;
  const a = bare(n.arguments[0]);
  const nodes = (a?.type === "ArrayExpression" ? a.elements : [a]).filter(
    Boolean,
  );
  const except = nodes.flatMap((x: any) => {
    const spec = literal(x);
    return spec?.startsWith("!") ? [spec.slice(1)] : [];
  });
  return { kind: "glob", nodes, ...(except.length && { except }) };
}
export function parse(file: string, source: string): Parsed {
  const p = parseSync(file, source);
  const requests: Request[] = [];
  const references: Reference[] = [];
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
  function add(start: number, spec?: string, range?: [number, number]) {
    const known = offsets.get(start);
    if (known) return known;
    const r: Request = { spec: spec ?? "<computed>", ...position(start) };
    if (spec === undefined) r.dynamic = true;
    else if (range) r.range = range;
    requests.push(r);
    offsets.set(start, r);
    return r;
  }
  // TypeScript emits require calls for static imports in CommonJS sources.
  const commonjs = /\.c[jt]sx?$/.test(file);
  for (const item of p.module.staticImports) {
    const r = add(item.moduleRequest.start, item.moduleRequest.value, [
      item.moduleRequest.start,
      item.moduleRequest.end,
    ]);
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
      const r = add(e.moduleRequest.start, e.moduleRequest.value, [
        e.moduleRequest.start,
        e.moduleRequest.end,
      ]);
      if (first && e.isType) r.typeOnly = true;
      if (!e.isType) delete r.typeOnly;
      if (commonjs) r.require = true;
      const original = e.importName.name ?? "*";
      (r.forward ??= Object.create(null))[e.exportName.name ?? "*"] = original;
      if (!r.names?.includes(original)) (r.names ??= []).push(original);
    }
  const set = (r: Request, mode?: boolean) => {
    if (mode ?? commonjs) r.require = true;
    else delete r.require;
  };
  // Oxc module records omit empty import and export lists and every
  // declaration inside an ambient module, so those come from the syntax tree.
  function statements(body: any[], ambient: boolean) {
    for (const n of body) {
      if (n.type === "TSModuleDeclaration" && n.body?.body)
        statements(n.body.body, true);
      if (
        n.type !== "ImportDeclaration" &&
        n.type !== "ExportNamedDeclaration" &&
        n.type !== "ExportAllDeclaration"
      )
        continue;
      if (!n.source) continue;
      const known = offsets.has(n.source.start);
      const r = add(n.source.start, literal(n.source), span(n.source));
      set(r, resolutionMode(n.attributes));
      if (n.importKind === "type" || n.exportKind === "type") r.typeOnly = true;
      if (known || !ambient) continue;
      const specifiers: any[] = n.specifiers ?? [];
      if (
        specifiers.length &&
        specifiers.every(
          (x) => x.importKind === "type" || x.exportKind === "type",
        )
      )
        r.typeOnly = true;
      if (n.type === "ImportDeclaration") {
        r.names = specifiers.map((x) =>
          x.type === "ImportDefaultSpecifier"
            ? "default"
            : x.type === "ImportNamespaceSpecifier"
              ? "*"
              : exportedName(x.imported),
        );
        continue;
      }
      const pairs: [string, string][] =
        n.type === "ExportAllDeclaration"
          ? [[exportedName(n.exported), "*"]]
          : specifiers.map((x) => [
              exportedName(x.exported),
              exportedName(x.local),
            ]);
      for (const [exported, original] of pairs) {
        (r.forward ??= Object.create(null))[exported] = original;
        if (!r.names?.includes(original)) (r.names ??= []).push(original);
      }
    }
  }
  statements(p.program.body as any[], false);
  function refer(kind: Reference["kind"], node: any, except?: string[]) {
    if (!node) return;
    const r: Reference = { kind, ...position(node.start) };
    if (except) r.except = except;
    const spec = literal(node),
      range = span(node);
    if (spec !== undefined) r.spec = spec;
    if (spec !== undefined && range) r.range = range;
    references.push(r);
  }
  if (
    p.module.dynamicImports.length ||
    /\brequire\b|\bimport\s*(?:\(|\/|\.)|\b(?:vi|jest|URL)\b/.test(source)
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
          span(n.moduleReference.expression),
        );
        if (n.importKind === "type") r.typeOnly = true;
      }
      if (n.type === "ImportExpression")
        add(n.source.start, literal(n.source), span(n.source));
      if (n.type === "TSImportType") {
        const r = add(n.source.start, literal(n.source), span(n.source));
        r.typeOnly = true;
        // A type query follows the resolution mode of the file that contains it.
        set(r, importTypeMode(n));
      }
      if (n.type === "TSExternalModuleReference")
        add(
          n.expression.start,
          literal(n.expression),
          span(n.expression),
        ).require = true;
      if (n.type === "CallExpression") {
        const call = callRequest(n);
        if (call) {
          const { node, require } = call;
          const r = add(node.start, literal(node), span(node));
          if (require) r.require = true;
        }
        const c = bare(n.callee);
        if (runner(c) && n.arguments[0]?.type !== "ImportExpression")
          refer("mock", n.arguments[0]);
      }
      const asset = assets(n);
      for (const x of asset?.nodes ?? []) refer(asset!.kind, x, asset!.except);
      for (const k in n) if (typeof n[k] === "object") visit(n[k]);
    }
    visit(p.program);
  }
  return {
    requests,
    references,
    errors: p.errors.map((e) => ({
      message: e.message,
      ...position(e.labels?.[0]?.start ?? 0),
    })),
  };
}
