import { test } from "node:test";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
import { spawnSync } from "node:child_process";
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
