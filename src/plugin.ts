import { relative, resolve } from "node:path";
import { Project } from "./project.ts";
import { loadConfig, matches } from "./config.ts";
import { literal, callArgument } from "./source.ts";
import { Diagnostics } from "./analysis.ts";

let active: { key: string; p: Project; time: number } | undefined;
function create(context: any) {
  const { root = ".", config } = context.options[0] ?? {};
  const dir = resolve(context.cwd, root);
  const file = relative(dir, context.filename);
  if (file.startsWith("../")) return {};
  const key = JSON.stringify([dir, config]);
  if (!active || active.key !== key || Date.now() - active.time > 5000) {
    active = {
      key,
      p: new Project(
        dir,
        loadConfig(dir, config ? resolve(dir, config) : undefined),
        true,
      ),
      time: Date.now(),
    };
  }
  const p = active.p;
  if (p.generated(file) || matches(file, p.cfg.ignore)) return {};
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
        false,
        n.importKind === "type" ||
          (n.specifiers?.length > 0 &&
            n.specifiers.every((s: any) => s.importKind === "type")),
      ),
    ExportNamedDeclaration: (n: any) =>
      visit(
        n.source,
        false,
        n.exportKind === "type" ||
          (n.specifiers?.length > 0 &&
            n.specifiers.every((s: any) => s.exportKind === "type")),
      ),
    ExportAllDeclaration: (n: any) =>
      visit(n.source, false, n.exportKind === "type"),
    ImportExpression: (n: any) => visit(n.source),
    TSExternalModuleReference: (n: any) => visit(n.expression, true),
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
