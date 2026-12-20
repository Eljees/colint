import { test } from "node:test";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
import { check } from "./index.ts";
const workspace = {
  "apps/web/package.json": '{"name":"web","dependencies":{"kit":"*"}}',
  "apps/api/package.json": '{"name":"api","exports":{"./*":"./src/*"}}',
  "apps/api/src/run.ts": "export type A=string",
  "packages/kit/package.json": '{"name":"kit","exports":{".":"./index.ts"}}',
  "packages/kit/index.ts": 'export {value} from "./private.ts"',
  "packages/kit/private.ts": "export const value = 1",
};
test("apply the role before package exports and reject deep paths", (t) => {
  const root = project(t, {
    ...workspace,
    "apps/web/main.ts": `import type {A} from 'api/run.ts'
 import {value} from 'kit'
 import 'kit/private.ts'
 import '../../packages/kit/private.ts'
 import('api/run.ts')`,
  });
  const r = check(root, {
    entrypoints: ["apps/web/main.ts", "apps/api/src/run.ts"],
  });
  assert.deepEqual(
    r.findings.map((x) => x.rule).sort(),
    [
      "application-isolation",
      "application-isolation",
      "dependency",
      "dependency",
      "broad-export",
      "public-api",
      "public-api",
    ].sort(),
  );
});
test("type-only file cycles and independent edges between packages both count", (t) => {
  const root = project(t, {
    "a.ts": 'import type {B} from "./b.ts"',
    "b.ts": 'import type {A} from "./a.ts"',
    "packages/foo/package.json":
      '{"name":"foo","exports":"./lib.ts","dependencies":{"bar":"*"}}',
    "packages/bar/package.json":
      '{"name":"bar","exports":"./lib.ts","dependencies":{"foo":"*"}}',
    "packages/foo/lib.ts": "",
    "packages/bar/lib.ts": "",
    "packages/foo/other.ts": 'import "bar"',
    "packages/bar/other.ts": 'import "foo"',
  });
  const r = check(root, { entrypoints: ["**/other.ts"] });
  assert.deepEqual(r.findings.map((x) => x.rule).sort(), [
    "cycle",
    "workspace-cycle",
  ]);
  for (const f of r.findings) assert.equal(f.cycle?.[0], f.cycle?.at(-1));
});
test("aliases, CommonJS and named forwards cannot hide forbidden layers", (t) => {
  const root = project(t, {
    "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
    "src/ui.ts":
      'import {show} from "@/barrel"; require("./server.ts"); import("./" + "server.ts"); import(x);',
    "src/server.ts": "export const secret=1",
    "src/barrel.ts": 'export {secret as show} from "./server.ts"',
    "src/unused.ts": "",
    "src/not-used.test.ts": 'import "./unused.ts"',
  });
  const config = {
    layers: { ui: ["src/ui.ts"], server: ["src/server.ts"] },
    layerImports: { ui: [] },
    entrypoints: ["src/ui.ts"],
  };
  const r = check(root, config);
  assert.deepEqual(r.findings.map((x) => x.rule).sort(), [
    "layer",
    "layer",
    "orphan",
    "re-export",
    "unresolved",
  ]);
  assert.equal(
    r.findings.find((x) => x.rule === "orphan")?.file,
    "src/unused.ts",
  );
});
test("unused exceptions fail, shared aliases respect a local scope and entry points stay public", (t) => {
  const root = project(t, {
    ...workspace,
    "apps/web/view.ts": 'import {value} from "kit"; import "./actions/read.ts"',
    "apps/web/actions/read.ts": 'import "../view.ts"',
  });
  const cfg = {
    entrypoints: ["apps/web/view.ts"],
    exceptions: [
      {
        from: "apps/web/actions/*.ts",
        to: "apps/web/view.ts",
        rule: "directory-visibility" as const,
        reason: "Use the public view.",
      },
    ],
  };
  assert.deepEqual(
    check(root, cfg)
      .findings.map((x) => x.rule)
      .sort(),
    ["broad-export", "cycle", "orphan"],
  );
  assert.ok(
    check(root, {
      ...cfg,
      overrides: [
        { files: ["apps/web/**"], colocation: { ancestorImports: "allow" } },
      ],
    }).findings.some((x) => x.rule === "unused-exception"),
  );
  assert.throws(() =>
    check(root, { exceptions: [{ ...cfg.exceptions[0], reason: " " }] }),
  );
  assert.throws(() =>
    check(root, { workspaces: { a: ["apps/*"], b: ["apps/api"] } }),
  );
});
test("same-package imports cannot use the public name to avoid colocation", (t) => {
  const root = project(t, {
    "package.json": '{"name":"self","exports":{".":"./root.ts"}}',
    "root.ts": "",
    "a/x.ts": 'import "self"; import "self/private"',
  });
  const r = check(root, { entrypoints: ["a/x.ts"] });
  assert.deepEqual(r.findings.map((f) => f.rule).sort(), [
    "directory-visibility",
    "public-api",
  ]);
});
test("cross-package consumers count even when the manifest uses scoped wildcards", (t) => {
  const root = project(t, {
    "packages/lib/package.json":
      '{"name":"lib","exports":{"./tools/*":"./tools/*.ts"}}',
    "packages/lib/tools/format.ts": "",
    "apps/web/package.json": '{"name":"web"}',
    "apps/web/start.ts": 'import "lib/tools/format"',
  });
  const cfg = {
    entrypoints: ["apps/web/start.ts"],
    exceptions: [
      {
        rule: "dependency" as const,
        from: "apps/web/start.ts",
        to: "lib/tools/format",
        reason: "The build injects this package.",
      },
    ],
  };
  assert.deepEqual(check(root, cfg).findings, []);
});
test("unknown roles and overlapping layers must fail before the scan", (t) => {
  const root = project(t, { "a.ts": "" });
  assert.throws(() => check(root, { applications: ["other"] }));
  assert.throws(() => check(root, { layers: { a: ["*.ts"], b: ["a.ts"] } }));
});
test("type queries and type exports resolve the types condition", (t) => {
  const root = project(t, {
    "packages/types/package.json":
      '{"name":"contracts","exports":{".":{"types":"./types.d.ts"}}}',
    "packages/types/types.d.ts": "export type T=string",
    "apps/web/package.json": '{"dependencies":{"contracts":"*"}}',
    "apps/web/entry.ts":
      'export type {T} from "contracts"; type Value=import /*keep*/ ("contracts").T',
  });
  const r = check(root, { entrypoints: ["apps/web/entry.ts"] });
  assert.equal(r.local, 2);
  assert.deepEqual(r.findings, []);
});
