import { relative, resolve } from "node:path";
import { locate, real } from "./paths.ts";
import { statSync } from "node:fs";
import { Project, group } from "./project.ts";
import { loadConfig, matches } from "./config.ts";
import {
  assets,
  literal,
  callRequest,
  resolutionMode,
  importTypeMode,
} from "./source.ts";
import { Diagnostics } from "./analysis.ts";

let active:
  | {
      key: string;
      p?: Project;
      error?: string;
      time: number;
    }
  | undefined;
// Oxlint gives no lint batch identity, and the editor lints one document at a
// time, so each file reports a broken policy; otherwise a later file hides it.
function policyError(context: any, message: string) {
  return {
    Program: (node: any) =>
      context.report({ node, message: "[policy] " + message.slice(0, 2000) }),
  };
}
function create(context: any): Record<string, (node: any) => void> {
  const { root = ".", config } = context.options[0] ?? {};
  const dir = resolve(context.cwd, root);
  // A mistyped root would put every file outside it and silently skip all checks.
  let directory = false;
  try {
    directory = !!statSync(dir, { throwIfNoEntry: false })?.isDirectory();
  } catch {}
  if (!directory)
    return policyError(context, "Root " + dir + " is not a directory.");
  const base = real(dir);
  const file = relative(base, locate(base, context.filename));
  if (file.startsWith("../")) return {};
  const key = JSON.stringify([dir, config]);
  if (!active || active.key !== key || Date.now() - active.time > 5000) {
    active = { key, time: Date.now() };
    try {
      active.p = new Project(
        dir,
        loadConfig(dir, config ? resolve(dir, config) : undefined),
        true,
      );
    } catch (err) {
      active.error = String((err as Error)?.message ?? err).slice(0, 2000);
    }
  }
  const state = active;
  if (!state.p) return policyError(context, state.error!);
  const p = state.p;
  if (p.generated(file) || matches(file, p.cfg.ignore)) return {};
  // Editor files and non-source targets are outside the inventory that the project validated.
  try {
    group(file, p.cfg.layers);
  } catch (err) {
    return policyError(context, (err as Error).message);
  }
  // TypeScript emits require calls for static imports in CommonJS sources.
  const commonjs = /\.c[jt]sx?$/.test(file);
  function visit(node: any, require = false, typeOnly = false) {
    if (!node) return;
    const value = literal(node);
    const d = new Diagnostics(p);
    try {
      d.edge(
        p.edge(file, {
          spec: value ?? "<computed>",
          dynamic: value === undefined,
          line: 1,
          column: 1,
          require,
          typeOnly,
        }),
      );
    } catch (err) {
      context.report({ node, message: "[policy] " + (err as Error).message });
      return;
    }
    show(node, d);
  }
  function show(node: any, d: Diagnostics) {
    for (const f of d.findings)
      context.report({
        node,
        message: "[" + f.rule + "] " + f.message + " Target " + f.target,
      });
  }
  function use(n: any) {
    const asset = assets(n);
    for (const node of asset?.nodes ?? []) {
      const spec = literal(node);
      if (spec === undefined) continue;
      const d = new Diagnostics(p);
      for (const to of p.referenced(file, { ...asset!, spec }))
        d.development({ from: file, to, line: 1, column: 1, spec });
      show(node, d);
    }
  }
  return {
    ImportDeclaration: (n: any) =>
      visit(
        n.source,
        resolutionMode(n.attributes) ?? commonjs,
        n.importKind === "type" ||
          (n.specifiers?.length > 0 &&
            n.specifiers.every((s: any) => s.importKind === "type")),
      ),
    ExportNamedDeclaration: (n: any) =>
      visit(
        n.source,
        resolutionMode(n.attributes) ?? commonjs,
        n.exportKind === "type" ||
          (n.specifiers?.length > 0 &&
            n.specifiers.every((s: any) => s.exportKind === "type")),
      ),
    ExportAllDeclaration: (n: any) =>
      visit(
        n.source,
        resolutionMode(n.attributes) ?? commonjs,
        n.exportKind === "type",
      ),
    ImportExpression: (n: any) => visit(n.source),
    TSExternalModuleReference: (n: any) =>
      visit(n.expression, true, n.parent?.importKind === "type"),
    TSImportType: (n: any) =>
      visit(n.source ?? n.argument, importTypeMode(n) ?? commonjs, true),
    CallExpression: (n: any) => {
      const call = callRequest(n);
      if (call) visit(call.node, call.require);
      use(n);
    },
    NewExpression: use,
  };
}
export default {
  meta: { name: "colint" },
  rules: {
    boundaries: {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: {
              config: { type: "string" },
              root: { type: "string" },
            },
            additionalProperties: false,
          },
        ],
      },
      create,
    },
  },
};
