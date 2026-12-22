import { test } from "node:test";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
import { check, plan, type Config } from "./index.ts";

const rows = (root: string, rule: string, cfg: Config) =>
  check(root, cfg)
    .findings.filter((f) => f.rule === rule)
    .map((f) => [f.file, f.line, f.target]);

const fakes: Config = {
  entrypoints: ["src/main.ts"],
  tests: ["**/*.test.ts", "**/*-fake.ts", "**/test/**"],
};

test("a production import of a test or development file is a finding", (t) => {
  const root = project(t, {
    "src/main.ts": `import { store } from "./store-fake.ts"
import type { Row } from "./store-fake.ts"
const seed = await import("../scripts/seed.ts")
const rows = require("./test/rows.json")
import "./cart.ts"
import.meta.resolve("./store-fake.ts")
import.meta.resolve("./cart.ts")`,
    "src/cart.ts": "",
    "src/store-fake.ts": "export type Row = string; export const store = 1",
    "src/test/rows.json": "[]",
    "scripts/seed.ts": "",
  });
  assert.deepEqual(rows(root, "development-import", fakes), [
    ["src/main.ts", 1, "src/store-fake.ts"],
    ["src/main.ts", 2, "src/store-fake.ts"],
    ["src/main.ts", 3, "scripts/seed.ts"],
    ["src/main.ts", 4, "src/test/rows.json"],
    ["src/main.ts", 6, "src/store-fake.ts"],
  ]);
});
test("a test or development file can import tests, helpers and production", (t) => {
  const root = project(t, {
    "src/main.ts": "",
    "src/main.test.ts":
      'import "./main.ts"; import "./store-fake.ts"; import "./base.test.ts"',
    "src/base.test.ts": "",
    "src/store-fake.ts": 'import "./main.ts"',
    "scripts/seed.ts": 'import "../src/store-fake.ts"',
  });
  assert.deepEqual(rows(root, "development-import", fakes), []);
});
test("a production import of the test support of a different workspace is a finding", (t) => {
  const root = project(t, {
    "apps/shop/package.json":
      '{"name":"shop","main":"./main.ts","dependencies":{"kit":"*"}}',
    "apps/shop/main.ts": 'import "kit/test-support"',
    "packages/kit/package.json":
      '{"name":"kit","exports":{"./test-support":"./test/support.ts"}}',
    "packages/kit/test/support.ts": "",
  });
  assert.deepEqual(
    check(root).findings.map((f) => [f.rule, f.file, f.target]),
    [
      [
        "development-import",
        "apps/shop/main.ts",
        "packages/kit/test/support.ts",
      ],
    ],
  );
});
test("a development-import exception hides one edge and goes stale with it", (t) => {
  const files = {
    "src/main.ts": 'import "./store-fake.ts"; import "./cart.ts"',
    "src/cart.ts": 'import "./store-fake.ts"',
    "src/store-fake.ts": "",
  };
  const cfg: Config = {
    ...fakes,
    exceptions: [
      {
        rule: "development-import",
        from: "src/main.ts",
        to: "src/store-fake.ts",
        reason: "The demo mode runs the store of the tests.",
      },
    ],
  };
  const found = (tree: Record<string, string>) =>
    check(project(t, tree), cfg).findings.map((f) => [f.rule, f.file]);
  assert.deepEqual(found(files), [["development-import", "src/cart.ts"]]);
  assert.deepEqual(
    found({ ...files, "src/main.ts": 'import "./cart.ts"' }).sort(),
    [
      ["development-import", "src/cart.ts"],
      ["unused-exception", "src/main.ts"],
    ],
  );
});
test("a test or development file that no file uses is an orphan", (t) => {
  const root = project(t, {
    "src/main.ts": "",
    "src/main.test.ts": 'import "./store-fake.ts"',
    "src/store-fake.ts": "",
    "src/clock-fake.ts": "",
    "src/chain-fake.ts": 'import "./link-fake.ts"',
    "src/link-fake.ts": "",
    "test/rows.ts": "",
    "scripts/seed.ts": "",
    "vite.config.ts": "",
  });
  assert.deepEqual(
    rows(root, "orphan", fakes).map(([file]) => file),
    [
      "scripts/seed.ts",
      "src/chain-fake.ts",
      "src/clock-fake.ts",
      "test/rows.ts",
    ],
  );
  assert.deepEqual(
    rows(root, "orphan", {
      ...fakes,
      entrypoints: ["src/{main,chain-fake}.ts", "scripts/*.ts"],
      toolEntrypoints: ["test/**", "**/*.test.ts", "**/*.config.ts"],
    }).map(([file]) => file),
    ["src/clock-fake.ts"],
  );
});
test("override tool entry points add to the defaults", (t) => {
  const root = project(t, {
    "src/main.ts": "",
    "src/main.test.ts": 'import "./main.ts"',
    "src/__tests__/main.ts": "",
    "lib/__tests__/rows.ts": "",
  });
  assert.deepEqual(
    rows(root, "orphan", {
      entrypoints: ["src/main.ts"],
      overrides: [{ files: ["src/**"], toolEntrypoints: ["**/__tests__/**"] }],
    }).map(([file]) => file),
    ["lib/__tests__/rows.ts"],
  );
});
test("a static URL or a glob that names a file uses the file", (t) => {
  const root = project(t, {
    "src/main.ts": `new Worker(new URL("./job.ts?worker", import.meta.url))
import.meta.glob(["./pages/**/*.ts", "!./pages/hidden.ts"])`,
    "src/job.ts": "",
    "src/pages/[id]/home.ts": "",
    "src/other.ts": "",
    "src/pages/[id]/run.test.ts": `fork(new URL("../../child-fake.ts", import.meta.url))
new URL("../../other.ts", import.meta.url)
import.meta.glob("./cases/*.ts")`,
    "src/pages/[id]/cases/one-fake.ts": "",
    "src/child-fake.ts": "",
    "src/unused-fake.ts": `new URL("./unused-fake.ts", import.meta.url)
import.meta.glob("./unused-*.ts")`,
  });
  assert.deepEqual(
    rows(root, "orphan", fakes).map(([file]) => file),
    ["src/other.ts", "src/unused-fake.ts"],
  );
});
test("a static URL or a glob in production that names a development file is a finding", (t) => {
  const files = {
    "src/main.ts": `new Worker(new URL("./job-fake.ts?worker", import.meta.url))
import.meta.glob("./cases/*.{ts,json}")
import.meta.glob(["./pages/*.ts", "!./pages/*.test.ts"])
new URL("./job.ts", import.meta.url)`,
    "src/job.ts": "",
    "src/job-fake.ts": "",
    "src/cases/one.ts": "",
    "src/cases/one-fake.ts": "",
    "src/pages/home.ts": "",
    "src/pages/home.test.ts": `new URL("../job-fake.ts", import.meta.url)
import.meta.glob("../cases/*.ts")`,
  };
  assert.deepEqual(rows(project(t, files), "development-import", fakes), [
    ["src/main.ts", 1, "src/job-fake.ts"],
    ["src/main.ts", 2, "src/cases/one-fake.ts"],
  ]);
  const cfg: Config = {
    ...fakes,
    exceptions: [
      {
        rule: "development-import",
        from: "src/main.ts",
        to: "src/job-fake.ts",
        reason: "The demo mode runs the job of the tests.",
      },
    ],
  };
  assert.deepEqual(rows(project(t, files), "development-import", cfg), [
    ["src/main.ts", 2, "src/cases/one-fake.ts"],
  ]);
});
test("a file that a glob excludes is not used", (t) => {
  const root = project(t, {
    "src/main.ts": 'import.meta.glob(["./pages/*.ts", "!./pages/hidden.ts"])',
    "src/pages/home.ts": "",
    "src/pages/hidden.ts": "",
  });
  assert.deepEqual(
    rows(root, "orphan", fakes).map(([file]) => file),
    ["src/pages/hidden.ts"],
  );
});
test("a file in a manifest script is an entry point", (t) => {
  const root = project(t, {
    "apps/shop/package.json":
      '{"scripts":{"build":"NODE_ENV=x node --import=./scripts/hook.ts \'scripts/build.ts\' && node ../../scripts/check.ts; echo src"}}',
    "apps/shop/scripts/build.ts": 'import "./text.ts"',
    "apps/shop/scripts/text.ts": "",
    "apps/shop/scripts/hook.ts": "",
    "apps/shop/scripts/old.ts": "",
    "scripts/check.ts": "",
  });
  assert.deepEqual(
    rows(root, "orphan", {}).map(([file]) => file),
    ["apps/shop/scripts/old.ts"],
  );
});
test("a file that a URL names stays used while the plan moves other files", (t) => {
  const root = project(t, {
    "src/orders/list.ts": 'import "../lib/run.ts"',
    "src/lib/run.ts": 'new URL("./job.ts", import.meta.url)',
    "src/lib/job.ts": "",
  });
  const p = plan(root, { entrypoints: ["src/orders/list.ts"] });
  assert.deepEqual(p.moves, [
    { from: "src/lib/run.ts", to: "src/orders/run.ts" },
  ]);
  assert.deepEqual(p.after.findings, []);
});
