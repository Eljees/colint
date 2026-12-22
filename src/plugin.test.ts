import { test } from "node:test";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, chmodSync } from "node:fs";
import { resolve } from "node:path";
import { check } from "./index.ts";
test("Oxlint reports type, re-export, dynamic and CommonJS violations on the import line", (t) => {
  const root = project(t, {
    "colint.config.json": '{"aliases":{"@":"src"}}',
    "src/a/private.ts": "export const x=1",
    "src/b/page.ts": `import type {x} from "../a/private.ts"
 export {x as y} from "@/a/private.ts"
 import("../a/private.ts")
 require("../a/private.ts")
 import "./deep/allowed.ts"`,
    "src/b/deep/allowed.ts": "",
    ".oxlintrc.json": JSON.stringify({
      jsPlugins: [{ name: "colint", specifier: resolve("dist/plugin.js") }],
      rules: { "colint/boundaries": "error" },
    }),
  });
  const r = spawnSync(
    resolve("node_modules/.bin/oxlint"),
    ["--format", "json", "src"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(r.status, 1, r.stderr + r.stdout);
  const rows = JSON.parse(r.stdout).diagnostics.filter((d: any) =>
    d.message.includes("directory-visibility"),
  );
  assert.deepEqual(
    rows.map((d: any) => d.labels[0].span.line).sort(),
    [1, 2, 3, 4],
  );
});
function oxlint(root: string) {
  const r = spawnSync(
    resolve("node_modules/.bin/oxlint"),
    ["--format", "json", "src"],
    { cwd: root, encoding: "utf8" },
  );
  const rows = JSON.parse(r.stdout).diagnostics.filter(
    (d: any) => d.code === "colint(boundaries)",
  );
  return { ...r, rows };
}
const rc = JSON.stringify({
  jsPlugins: [{ name: "colint", specifier: resolve("dist/plugin.js") }],
  rules: { "colint/boundaries": "error" },
});
test("Oxlint reports a policy error on each file instead of a failure", (t) => {
  const root = project(t, {
    "colint.config.json": '{"unknown":1}',
    "src/a.ts": 'import "./b.ts"',
    "src/b.ts": "",
    ".oxlintrc.json": rc,
  });
  const r = oxlint(root);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.deepEqual(
    r.rows.map((d: any) => d.message.startsWith("[policy]")),
    [true, true],
    r.stdout,
  );
});
test("Oxlint resolves type import-equals with the types condition", (t) => {
  const root = project(t, {
    "package.json": '{"name":"root","dependencies":{"kit":"*"}}',
    "src/a.ts": 'import type Kit = require("kit")',
    "packages/kit/package.json":
      '{"name":"kit","exports":{".":{"types":"./types.d.ts","default":"./run.js"}}}',
    "packages/kit/types.d.ts": "export {}",
    ".oxlintrc.json": rc,
  });
  const r = oxlint(root);
  assert.deepEqual(r.rows, [], r.stdout);
});
test("Oxlint reports a layer overlap as a policy error", (t) => {
  const root = project(t, {
    "colint.config.json":
      '{"layers":{"ui":["src/**"],"core":["src/a.ts"]},"layerImports":{"ui":["core"],"core":[]}}',
    "src/a.ts": "",
    ".oxlintrc.json": rc,
  });
  const r = oxlint(root);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.equal(r.rows.length, 1, r.stdout);
  assert.match(r.rows[0].message, /\[policy\] Conflicting groups/);
});
test("Oxlint resolves static imports of CommonJS sources with the require condition", (t) => {
  const root = project(t, {
    "package.json": '{"name":"root","dependencies":{"kit":"*"}}',
    "src/a.cts": 'import { x } from "kit"',
    "src/b.cts": 'type T = import("kit").T',
    "colint.config.json": '{"entrypoints":["src/*.cts"]}',
    "packages/kit/package.json":
      '{"name":"kit","exports":{".":{"require":"./run.cjs"}}}',
    "packages/kit/run.cjs": "",
    ".oxlintrc.json": rc,
  });
  const r = oxlint(root);
  assert.deepEqual(r.rows, [], r.stdout);
  assert.deepEqual(check(root).findings, []);
});
test("Oxlint reports a layer overlap of an imported non-source file as a policy error", (t) => {
  const root = project(t, {
    "colint.config.json":
      '{"layers":{"all":["src/**"],"data":["src/schema.json"]},"layerImports":{"all":["data"],"data":[]}}',
    "src/a.ts": 'import "./schema.json"',
    "src/schema.json": "{}",
    ".oxlintrc.json": rc,
  });
  const r = oxlint(root);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.deepEqual(
    r.rows.map((d: any) => d.message),
    ["[policy] Conflicting groups for src/schema.json in all, data"],
  );
});
test("Oxlint reports a root that is not a directory", (t) => {
  const root = project(t, {
    "src/a.ts": 'import "./missing.ts"',
    ".oxlintrc.json": JSON.stringify({
      jsPlugins: [{ name: "colint", specifier: resolve("dist/plugin.js") }],
      rules: { "colint/boundaries": ["error", { root: "missing" }] },
    }),
  });
  const r = oxlint(root);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.rows[0]?.message, /\[policy\] Root .* is not a directory/);
});
test("an explicit resolution mode selects the package condition", (t) => {
  const root = project(t, {
    "package.json": '{"name":"root","dependencies":{"kit":"*"}}',
    "colint.config.json": '{"entrypoints":["src/a.mts"]}',
    "src/a.mts": `import type {T} from "kit" with {"resolution-mode":"require"}
type U = import("kit", {with:{"resolution-mode":"require"}}).T`,
    "packages/kit/package.json":
      '{"name":"kit","exports":{".":{"require":"./run.cjs"}}}',
    "packages/kit/run.cjs": "",
    ".oxlintrc.json": rc,
  });
  assert.deepEqual(oxlint(root).rows, []);
  assert.deepEqual(check(root).findings, []);
});
test("the CLI and Oxlint both check imports inside ambient modules", (t) => {
  const root = project(t, {
    "colint.config.json":
      '{"entrypoints":["src/b/globals.d.ts"],"aliases":{"contracts":"src/a/private.ts"}}',
    "src/a/private.ts": "export type P = string",
    "src/b/globals.d.ts": `declare module "virtual:contracts" {
  import type {P} from "contracts"
  export const value: P
}`,
    ".oxlintrc.json": rc,
  });
  assert.deepEqual(
    oxlint(root).rows.map((d: any) => d.message.split("]")[0]),
    ["[directory-visibility"],
  );
  assert.deepEqual(
    check(root)
      .findings.filter((f) => f.file === "src/b/globals.d.ts")
      .map((f) => [f.rule, f.file, f.line]),
    [["directory-visibility", "src/b/globals.d.ts", 2]],
  );
});
test("Oxlint reports a root that it cannot read", (t) => {
  const root = project(t, {
    "src/a.ts": "",
    ".oxlintrc.json": JSON.stringify({
      jsPlugins: [{ name: "colint", specifier: resolve("dist/plugin.js") }],
      rules: { "colint/boundaries": ["error", { root: "locked/inner" }] },
    }),
  });
  mkdirSync(root + "/locked");
  chmodSync(root + "/locked", 0);
  let r;
  try {
    r = oxlint(root);
  } finally {
    chmodSync(root + "/locked", 0o700);
  }
  assert.match(r.rows[0]?.message, /\[policy\] Root .* is not a directory/);
});
test("the CLI and Oxlint report the same production imports of test files", (t) => {
  const root = project(t, {
    "colint.config.json":
      '{"entrypoints":["src/main.ts"],"tests":["**/*.test.ts","**/*-fake.ts"],"exceptions":[{"rule":"development-import","from":"src/main.ts","to":"src/clock-fake.ts","reason":"The demo mode stops the clock."}]}',
    "src/main.ts": `import "./clock-fake.ts"
import type { Store } from "./store-fake.ts"
export { store } from "./store-fake.ts"
import("./store-fake.ts")
require("./store-fake.ts")
new URL("./store-fake.ts", import.meta.url)
new URL("./clock-fake.ts", import.meta.url)
import.meta.glob(["./*.ts", "!./{clock-fake,*.test}.ts"])
import.meta.resolve("./store-fake.ts")`,
    "src/main.test.ts": 'import "./store-fake.ts"',
    "src/clock-fake.ts": "",
    "src/store-fake.ts": "export type Store = 1; export const store = 1",
    ".oxlintrc.json": rc,
  });
  const lines = oxlint(root).rows.map((d: any) => [
    d.message.split("]")[0].slice(1),
    d.filename,
    d.labels[0].span.line,
  ]);
  const found = check(root).findings.map((f) => [f.rule, f.file, f.line]);
  assert.deepEqual(
    found,
    [2, 3, 4, 5, 6, 8, 9].map((n) => ["development-import", "src/main.ts", n]),
  );
  assert.deepEqual(
    lines.sort((a: any, b: any) => a[2] - b[2]),
    found,
  );
});
