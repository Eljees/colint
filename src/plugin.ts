import { relative, resolve } from "node:path";
import { Project } from "./project.ts";
import { loadConfig, matches } from "./config.ts";
import { literal, callArgument } from "./source.ts";
import { Diagnostics } from "./analysis.ts";

let active:
  | {
      key: string;
      p?: Project;
      error?: string;
      time: number;
      reported?: string;
    }
  | undefined;
function create(context: any) {
  const { root = ".", config } = context.options[0] ?? {};
  const dir = resolve(context.cwd, root);
  const file = relative(dir, context.filename);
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
  if (!state.p) {
    // Oxlint runs the rule for each file; one diagnostic is enough to show a broken policy.
    // The editor lints the same file again after each change, so that file keeps it.
    if (state.reported && state.reported !== context.filename) return {};
    return {
      Program: (node: any) => {
        if (state.reported && state.reported !== context.filename) return;
        state.reported = context.filename;
        context.report({ node, message: "[policy] " + state.error });
      },
    };
  }
  const p = state.p;
  if (p.generated(file) || matches(file, p.cfg.ignore)) return {};
  // TypeScript emits require calls for static imports in CommonJS sources.
  const commonjs = /\.c[jt]sx?$/.test(file);
  function visit(node: any, require = false, typeOnly = false) {
    if (!node) return;
    const value = literal(node);
    const d = new Diagnostics(p);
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
    for (const f of d.findings)
      context.report({
        node,
        message: "[" + f.rule + "] " + f.message + " Target " + f.target,
      });
  }
  return {
    ImportDeclaration: (n: any) =>
      visit(
        n.source,
        commonjs,
        n.importKind === "type" ||
          (n.specifiers?.length > 0 &&
            n.specifiers.every((s: any) => s.importKind === "type")),
      ),
    ExportNamedDeclaration: (n: any) =>
      visit(
        n.source,
        commonjs,
        n.exportKind === "type" ||
          (n.specifiers?.length > 0 &&
            n.specifiers.every((s: any) => s.exportKind === "type")),
      ),
    ExportAllDeclaration: (n: any) =>
      visit(n.source, commonjs, n.exportKind === "type"),
    ImportExpression: (n: any) => visit(n.source),
    TSExternalModuleReference: (n: any) =>
      visit(n.expression, true, n.parent?.importKind === "type"),
    TSImportType: (n: any) => visit(n.source ?? n.argument, false, true),
    CallExpression: (n: any) => visit(callArgument(n), true),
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
