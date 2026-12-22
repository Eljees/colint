import { test } from "node:test";
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
const cli = resolve("src/cli.ts");
function run(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });
  return { out: r.stdout, err: r.stderr, status: r.status };
}
function snapshot(root: string) {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name === ".colint" || name === ".git") continue;
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return files;
}
const read = (root: string, file: string) =>
  readFileSync(join(root, file), "utf8");
const simple = {
  "src/main.ts": 'import "./cart/page.ts"',
  "src/cart/page.ts": 'import { format } from "../lib/format.ts"; format;',
  "src/lib/format.ts": "export const format = 1",
  "colint.config.json": '{"entrypoints":["src/main.ts"]}',
};
test("apply refuses a plan from an older run and changes no file", (t) => {
  const root = project(t, simple);
  assert.equal(run(root, "plan").status, 1);
  assert.equal(run(root, "check").status, 1);
  const before = snapshot(root);
  const r = run(root, "plan", "--apply");
  assert.equal(r.status, 2, r.out);
  assert.match(r.err, /generation/i);
  assert.deepEqual(snapshot(root), before);
});
test("apply moves the planned files and rewrites relative imports", (t) => {
  const root = project(t, simple);
  assert.equal(run(root, "plan").status, 1);
  const r = run(root, "plan", "--apply");
  assert.equal(r.status, 0, r.err + r.out);
  assert.match(r.out, /src\/lib\/format\.ts → src\/cart\/format\.ts/);
  assert.equal(read(root, "src/cart/format.ts"), "export const format = 1");
  assert.deepEqual(readdirSync(join(root, "src")).sort(), ["cart", "main.ts"]);
  assert.equal(
    read(root, "src/cart/page.ts"),
    'import { format } from "./format.ts"; format;',
  );
  assert.equal(run(root, "check").status, 0);
});
const monorepo = {
  "package.json": '{"name":"root","private":true}',
  "colint.config.json":
    '{"entrypoints":["apps/shop/src/main.ts","packages/ui/src/index.ts"]}',
  "apps/shop/package.json":
    '{"name":"shop","imports":{"#lib/*":"./src/lib/*.ts"},"dependencies":{"ui":"*"}}',
  "apps/shop/tsconfig.json":
    '{"compilerOptions":{"module":"nodenext","paths":{"@/*":["./src/*"]}}}',
  "apps/shop/src/main.ts": 'import "./cart/checkout/page.ts";',
  "apps/shop/src/cart/checkout/page.ts": [
    'import { total } from "../../lib/total.js";',
    'import type { Price } from "@/lib/price";',
    'export type { Price } from "@/lib/price";',
    'import { fee } from "#lib/fee";',
    'const lazy = await import("../../lib/lazy.ts");',
    "const legacy = require('../../lib/legacy.cjs');",
    "export const page = [total, fee, lazy, legacy];",
  ].join("\n"),
  "apps/shop/src/lib/fee.ts": "export const fee = 1;",
  "apps/shop/src/lib/lazy.ts": "export const lazy = 1;",
  "apps/shop/src/lib/legacy.cjs": "module.exports = 1;",
  "apps/shop/src/lib/price.ts": "export type Price = number;",
  "apps/shop/src/lib/total.ts": [
    'import { round } from "../shared/round.ts";',
    'import { money } from "../shared/money";',
    "export const total = round(money);",
  ].join("\n"),
  "apps/shop/src/shared/money/index.ts": "export const money = 1;",
  "apps/shop/src/shared/round.ts": "export const round = (x: number) => x;",
  "packages/ui/package.json":
    '{"name":"ui","exports":{".":"./src/index.ts","./*":"./src/*.ts"}}',
  "packages/ui/src/index.ts": 'export { form } from "ui/forms/form";',
  "packages/ui/src/forms/form.ts":
    'import { button } from "ui/widgets/button";\nexport const form = button;',
  "packages/ui/src/widgets/button.ts": "export const button = 1;",
};
test("apply keeps the form of alias, package and relative specifiers", (t) => {
  const root = project(t, monorepo);
  assert.equal(run(root, "plan").status, 1);
  const r = run(root, "plan", "--apply");
  assert.equal(r.status, 1, r.err + r.out);
  const shop = "apps/shop/src/cart/checkout/";
  assert.equal(
    read(root, shop + "page.ts"),
    [
      'import { total } from "./total.js";',
      'import type { Price } from "@/cart/checkout/price";',
      'export type { Price } from "@/cart/checkout/price";',
      'import { fee } from "#lib/fee";',
      'const lazy = await import("./lazy.ts");',
      "const legacy = require('./legacy.cjs');",
      "export const page = [total, fee, lazy, legacy];",
    ].join("\n"),
  );
  assert.equal(
    read(root, shop + "total.ts"),
    [
      'import { round } from "./round.ts";',
      'import { money } from ".";',
      "export const total = round(money);",
    ].join("\n"),
  );
  assert.equal(
    read(root, "packages/ui/src/forms/form.ts"),
    'import { button } from "ui/forms/button";\nexport const form = button;',
  );
  assert.equal(read(root, "apps/shop/src/lib/fee.ts"), "export const fee = 1;");
  assert.match(
    r.out,
    /Skip apps\/shop\/src\/lib\/fee\.ts → apps\/shop\/src\/cart\/checkout\/fee\.ts\. Cannot rewrite apps\/shop\/src\/cart\/checkout\/page\.ts:4 #lib\/fee/,
  );
  run(root, "check");
  const check = { out: read(root, ".colint/report.json") };
  const rules = JSON.parse(check.out).findings.map(
    (f: { rule: string; file: string }) => f.rule + " " + f.file,
  );
  assert.deepEqual(rules.sort(), [
    "broad-export packages/ui/package.json",
    "directory-visibility apps/shop/src/cart/checkout/page.ts",
    "placement apps/shop/src/lib/fee.ts",
  ]);
});
const risky = {
  "colint.config.json": '{"entrypoints":["src/main.ts"]}',
  "src/main.ts": 'import "./feat/a/b/v.ts"',
  "src/feat/a/b/v.ts": 'import "../../../shared/u.ts"; import "./x.ts"',
  "src/feat/a/b/x.ts": "export {}",
  "src/shared/u.ts": 'import "../lib/x.ts"',
  "src/lib/x.ts": "export {}",
};
test("apply skips and lists a move that has a planning risk", (t) => {
  const root = project(t, risky);
  assert.equal(run(root, "plan").status, 1);
  const r = run(root, "plan", "--apply");
  assert.match(
    r.out,
    /Skip src\/lib\/x\.ts → src\/shared\/x\.ts\. Occupied destination src\/feat\/a\/b\/x\.ts/,
  );
  assert.equal(read(root, "src/lib/x.ts"), "export {}");
  assert.equal(read(root, "src/feat/a/b/u.ts"), 'import "../../../lib/x.ts"');
  assert.equal(
    read(root, "src/feat/a/b/v.ts"),
    'import "./u.ts"; import "./x.ts"',
  );
});
test("dry run lists the moves and edits and changes no file", (t) => {
  const root = project(t, simple);
  assert.equal(run(root, "plan").status, 1);
  const before = snapshot(root);
  const r = run(root, "plan", "--apply", "--dry-run");
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /Move src\/lib\/format\.ts → src\/cart\/format\.ts/);
  assert.match(
    r.out,
    /Edit src\/cart\/page\.ts:1 \.\.\/lib\/format\.ts → \.\/format\.ts/,
  );
  assert.deepEqual(snapshot(root), before);
});
test("apply lists a computed import for manual review", (t) => {
  const root = project(t, {
    ...simple,
    "src/main.ts":
      'import "./cart/page.ts"; const name = "x"; import(`./lib/${name}.ts`); import("./lib/" + name);',
  });
  assert.equal(run(root, "plan").status, 1);
  const r = run(root, "plan", "--apply");
  assert.match(r.out, /Review src\/main\.ts:1 <computed>\. Computed specifier/);
  assert.match(r.out, /src\/lib\/format\.ts → src\/cart\/format\.ts/);
});
test("apply stops when the files changed after the plan", (t) => {
  const root = project(t, simple);
  assert.equal(run(root, "plan").status, 1);
  writeFileSync(
    join(root, "src/main.ts"),
    'import "./cart/page.ts"; import "./lib/format.ts"',
  );
  const before = snapshot(root);
  const r = run(root, "plan", "--apply");
  assert.equal(r.status, 2, r.out);
  assert.match(r.err, /changed after the plan/);
  assert.deepEqual(snapshot(root), before);
});
test("apply moves tracked files with Git and untracked files on disk", (t) => {
  const root = project(t, {
    ...simple,
    "src/lib/extra.ts": "export const extra = 1",
    "src/cart/page.ts":
      'import { format } from "../lib/format.ts"; import { extra } from "../lib/extra.ts"; format; extra;',
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("add", "--", ":!src/lib/extra.ts");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  assert.equal(run(root, "plan").status, 1);
  assert.equal(run(root, "plan", "--apply").status, 0);
  const status = git("status", "--porcelain").split("\n").sort().join("\n");
  assert.match(status, /^R  src\/lib\/format\.ts -> src\/cart\/format\.ts$/m);
  assert.match(status, /^\?\? src\/cart\/extra\.ts$/m);
  assert.match(status, /^ M src\/cart\/page\.ts$/m);
});
test("apply rewrites import.meta.resolve paths and keeps package names", (t) => {
  const root = project(t, {
    ...simple,
    "src/lib/format.ts":
      'export const format = [import.meta.resolve("./size.ts"), import.meta.resolve("node:fs")];',
    "src/lib/size.ts": "export const size = 1;",
    "src/cart/size.ts": 'import { size } from "../lib/size.ts"; size;',
    "src/shop/size.ts": 'import { size } from "../lib/size.ts"; size;',
  });
  run(root, "plan");
  const r = run(root, "plan", "--apply");
  assert.match(r.out, /^skipped 0$/m);
  assert.match(r.out, /^reviews 0$/m);
  assert.equal(
    read(root, "src/cart/format.ts"),
    'export const format = [import.meta.resolve("../shared/size.ts"), import.meta.resolve("node:fs")];',
  );
});
test("apply rewrites mock paths and URL paths of moved files", (t) => {
  const root = project(t, {
    ...simple,
    "src/lib/format.ts":
      'export const format = new URL("./logo.svg", import.meta.url);',
    "src/lib/logo.svg": "<svg/>",
    "src/cart/page.test.ts":
      'import { vi } from "vitest"; vi.mock("../lib/format.ts"); import "./page.ts";',
  });
  assert.equal(run(root, "plan").status, 1);
  const r = run(root, "plan", "--apply");
  assert.equal(r.status, 0, r.err + r.out);
  assert.equal(
    read(root, "src/cart/format.ts"),
    'export const format = new URL("../lib/logo.svg", import.meta.url);',
  );
  assert.equal(
    read(root, "src/cart/page.test.ts"),
    'import { vi } from "vitest"; vi.mock("./format.ts"); import "./page.ts";',
  );
});
const planned = (root: string) =>
  JSON.parse(read(root, ".colint/plan.json")) as {
    moves: { from: string; to: string; subject?: string }[];
    risks: { message: string; files: string[] }[];
  };
test("plan never proposes a destination that an extensionless import reaches through another file", (t) => {
  const root = project(t, {
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
    "src/main.ts": 'import "./cart/page.ts"; import "./shop/page.ts";',
    "src/cart/page.ts": 'import "../lib/guide"; import "./guide.ts";',
    "src/cart/guide.ts": "export {}",
    "src/lib/guide.tsx": "export {}",
    "src/shop/page.ts": 'import "./card"; import "../util/card.ts";',
    "src/shop/card.tsx": "export {}",
    "src/util/card.ts": "export {}",
  });
  assert.equal(run(root, "plan").status, 1);
  const { moves, risks } = planned(root);
  assert.deepEqual(moves, []);
  assert.deepEqual(
    risks.map((r) => [r.files, r.message.split(".")[0]]),
    [
      [["src/lib/guide.tsx"], "Shadowed destination src/cart/guide"],
      [["src/util/card.ts"], "Shadowed destination src/shop/card"],
    ],
  );
  assert.match(
    risks[0].message,
    /At src\/cart\/page\.ts:1 \.\.\/lib\/guide: The specifier \.\/guide reaches src\/cart\/guide\.ts before src\/cart\/guide\.tsx/,
  );
  const r = run(root, "plan", "--apply", "--dry-run");
  assert.doesNotMatch(r.out, /Cannot rewrite/);
});
test("plan moves a test with the module of the same name and apply rewrites its mocks", (t) => {
  const root = project(t, {
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
    "src/main.ts": 'import "./cart/page.ts"',
    "src/cart/page.ts": 'import { format } from "../lib/util/format"; format;',
    "src/lib/util/format.ts":
      'import { round } from "../round.ts"; export const format = round;',
    "src/lib/round.ts": "export const round = 1",
    "src/lib/util/format.test.ts": [
      'import { vi } from "vitest";',
      'vi.mock("./format");',
      'vi.mock("../round.ts");',
      'import { format } from "./format";',
      'import { round } from "../round.ts";',
      "format; round;",
    ].join("\n"),
  });
  assert.equal(run(root, "plan").status, 1);
  assert.deepEqual(
    planned(root).moves.filter((m) => m.from.startsWith("src/lib/util/")),
    [
      {
        from: "src/lib/util/format.test.ts",
        to: "src/cart/format.test.ts",
        subject: "src/lib/util/format.ts",
      },
      { from: "src/lib/util/format.ts", to: "src/cart/format.ts" },
    ],
  );
  const r = run(root, "plan", "--apply");
  assert.equal(r.status, 0, r.err + r.out);
  assert.equal(
    read(root, "src/cart/format.test.ts"),
    [
      'import { vi } from "vitest";',
      'vi.mock("./format");',
      'vi.mock("./round.ts");',
      'import { format } from "./format";',
      'import { round } from "./round.ts";',
      "format; round;",
    ].join("\n"),
  );
});
test("plan moves a test folder test that imports only one production module", (t) => {
  const root = project(t, {
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
    "src/main.ts": 'import "./cart/page.ts"',
    "src/cart/page.ts": 'import { total } from "../lib/util/total.ts"; total;',
    "src/lib/util/total.ts": "export const total = 1",
    "src/lib/util/__tests__/sum.test.ts":
      'import { total } from "../total.ts"; import { helper } from "../../../shared/test/helper.ts"; total; helper;',
    "src/shared/test/helper.ts": "export const helper = 1",
    "tests/total.test.ts":
      'import { total } from "../src/lib/util/total.ts"; total;',
  });
  assert.equal(run(root, "plan").status, 1);
  assert.deepEqual(planned(root).moves, [
    {
      from: "src/lib/util/__tests__/sum.test.ts",
      to: "src/cart/__tests__/sum.test.ts",
      subject: "src/lib/util/total.ts",
    },
    { from: "src/lib/util/total.ts", to: "src/cart/total.ts" },
    {
      from: "src/shared/test/helper.ts",
      to: "src/cart/__tests__/helper.ts",
    },
  ]);
  const r = run(root, "plan", "--apply");
  assert.doesNotMatch(r.out, /Skip|Review|Changed target/);
  assert.equal(
    read(root, "src/cart/__tests__/sum.test.ts"),
    'import { total } from "../total.ts"; import { helper } from "./helper.ts"; total; helper;',
  );
  assert.equal(
    read(root, "tests/total.test.ts"),
    'import { total } from "../src/cart/total.ts"; total;',
  );
});
test("plan keeps a test with two production imports and no module of its name in place", (t) => {
  const root = project(t, {
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
    "src/main.ts": 'import "./cart/page.ts"',
    "src/cart/page.ts": 'import { total } from "../lib/total.ts"; total;',
    "src/lib/total.ts": "export const total = 1",
    "src/lib/other.ts": "export const other = 1",
    "src/lib/both.test.ts":
      'import { total } from "./total.ts"; import { other } from "./other.ts"; total; other;',
  });
  assert.equal(run(root, "plan").status, 1);
  assert.deepEqual(planned(root).moves, [
    { from: "src/lib/total.ts", to: "src/cart/total.ts" },
  ]);
});
test("plan pairs a test only with a source module and not with a data file", (t) => {
  const root = project(t, {
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
    "src/main.ts": 'import "./cart/page.ts"',
    "src/cart/page.ts": 'import { total } from "../lib/total.ts"; total;',
    "src/lib/total.ts": "export const total = 1",
    "src/lib/examples.json": "[]",
    "src/lib/examples.test.ts":
      'import examples from "./examples.json"; examples;',
  });
  assert.equal(run(root, "plan").status, 1);
  assert.deepEqual(planned(root).moves, [
    { from: "src/lib/total.ts", to: "src/cart/total.ts" },
  ]);
});
test("apply keeps back a test and its module as one group", (t) => {
  const root = project(t, {
    "package.json": '{"imports":{"#lib/*":"./src/lib/*.ts"}}',
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
    "src/main.ts": 'import "./cart/page.ts"',
    "src/cart/page.ts": 'import { fee } from "#lib/fee"; fee;',
    "src/lib/fee.ts": "export const fee = 1",
    "src/lib/fee.test.ts": 'import { fee } from "./fee.ts"; fee;',
  });
  assert.equal(run(root, "plan").status, 1);
  assert.equal(planned(root).moves.length, 2);
  const r = run(root, "plan", "--apply");
  assert.match(
    r.out,
    /Skip src\/lib\/fee\.ts → src\/cart\/fee\.ts\. Cannot rewrite/,
  );
  assert.match(
    r.out,
    /Skip src\/lib\/fee\.test\.ts → src\/cart\/fee\.test\.ts\. The subject src\/lib\/fee\.ts stays/,
  );
  assert.equal(
    read(root, "src/lib/fee.test.ts"),
    'import { fee } from "./fee.ts"; fee;',
  );
});
test("apply keeps back a module when its test cannot move", (t) => {
  const root = project(t, {
    ...simple,
    "src/lib/format.test.ts":
      'import { vi } from "vitest"; vi.mock("./missing"); import { format } from "./format.ts"; format;',
  });
  assert.equal(run(root, "plan").status, 1);
  const r = run(root, "plan", "--apply");
  assert.match(
    r.out,
    /Skip src\/lib\/format\.test\.ts → src\/cart\/format\.test\.ts\. Cannot rewrite src\/lib\/format\.test\.ts:1 \.\/missing/,
  );
  assert.match(
    r.out,
    /Skip src\/lib\/format\.ts → src\/cart\/format\.ts\. Its test src\/lib\/format\.test\.ts stays/,
  );
  assert.equal(read(root, "src/lib/format.ts"), "export const format = 1");
});
