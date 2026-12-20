import { z } from "zod";
import pm from "picomatch";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";

export const rules = [
  "application-isolation",
  "layer",
  "public-api",
  "dependency",
  "broad-export",
  "directory-visibility",
  "placement",
  "unnecessary-sharing",
  "orphan",
  "cycle",
  "workspace-cycle",
  "re-export",
  "unresolved",
  "unused-exception",
  "parse",
] as const;
export type Rule = (typeof rules)[number];
const list = z.array(z.string().min(1));
const choice = z.enum(["off", "error"]);
const settings = {
  rules: z.partialRecord(z.enum(rules), choice).optional(),
  entrypoints: list.optional(),
  generated: list.optional(),
  tests: list.optional(),
  development: list.optional(),
  aliases: z.record(z.string(), z.string()).optional(),
  colocation: z
    .strictObject({
      sharedDirectories: list.min(1).optional(),
      ancestorImports: z.enum(["allow", "shared-only"]).optional(),
      descendantImports: z.enum(["allow", "deny"]).optional(),
    })
    .optional(),
};
const exception = z.strictObject({
  rule: z.enum(rules),
  from: z.string().min(1),
  to: z.string().min(1),
  reason: z.string().trim().min(1),
});
export const schema = z.strictObject({
  ...settings,
  $schema: z.string().optional(),
  ignore: list.optional(),
  workspaces: z.record(z.string(), list).optional(),
  applications: list.optional(),
  boundaries: z.record(z.string(), list).optional(),
  layers: z.record(z.string(), list).optional(),
  layerImports: z.record(z.string(), list).optional(),
  overrides: z
    .array(z.strictObject({ files: list.min(1), ...settings }))
    .optional(),
  exceptions: z.array(exception).optional(),
  external: list.optional(),
});
export type Config = z.input<typeof schema>;
export function defineConfig(config: Config) {
  return config;
}
export function configPath(root: string, filename?: string) {
  return filename
    ? resolve(filename)
    : ["colint.config.ts", "colint.config.json"]
        .map((f) => resolve(root, f))
        .find((f) => existsSync(f));
}
export function loadConfig(root: string, filename?: string): Config {
  const path = configPath(root, filename);
  if (!path) return {};
  if (path.endsWith(".json")) return JSON.parse(readFileSync(path, "utf8"));
  const req = createRequire(import.meta.url);
  delete req.cache[req.resolve(path)];
  const mod = req(path);
  return mod.default ?? mod;
}
const matchers = new Map<string, (v: string) => boolean>();
export function matches(file: string, patterns?: string[]) {
  return (
    patterns?.some((pattern) => {
      let m = matchers.get(pattern);
      if (!m) {
        m = pm(pattern, { dot: true, nonegate: true });
        matchers.set(pattern, m);
      }
      return m(file);
    }) ?? false
  );
}
export function validate(input: Config) {
  const cfg = schema.parse(input);
  cfg.workspaces ??= { applications: ["apps/*"], libraries: ["packages/*"] };
  for (const role of cfg.applications ?? [])
    if (!Object.hasOwn(cfg.workspaces, role))
      throw Error("Unknown application role " + role);
  for (const [names, policy] of [
    [cfg.workspaces, cfg.boundaries],
    [cfg.layers, cfg.layerImports],
  ] as const) {
    for (const [from, to] of Object.entries(policy ?? {}))
      for (const name of [from, ...to]) {
        if (!Object.hasOwn(names ?? {}, name))
          throw Error("Unknown group " + name);
      }
  }
  for (const e of cfg.exceptions ?? [])
    if (e.rule === "unused-exception" || e.rule === "parse")
      throw Error("Invalid exception " + e.rule);
  for (const x of [cfg, ...(cfg.overrides ?? [])]) {
    if (
      x.colocation?.sharedDirectories?.some(
        (s) => s.includes("/") || s === "." || s === "..",
      )
    )
      throw Error("Shared directories must be names");
  }
  return cfg;
}
export function settingsFor(file: string, cfg: Config) {
  const settings = {
    ...cfg,
    rules: { ...cfg.rules },
    aliases: { ...cfg.aliases },
    colocation: { sharedDirectories: ["shared"], ...cfg.colocation },
  };
  for (const o of cfg.overrides ?? [])
    if (matches(file, o.files)) {
      Object.assign(settings.rules, o.rules);
      Object.assign(settings.aliases, o.aliases);
      Object.assign(settings.colocation, o.colocation);
      for (const field of [
        "entrypoints",
        "generated",
        "tests",
        "development",
      ] as const)
        if (o[field])
          settings[field] = [...(settings[field] ?? []), ...o[field]!];
    }
  return settings;
}
