import { test } from "node:test";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
const cli = resolve("src/cli.ts");
const require = createRequire(import.meta.url);
function run(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });
  return { out: r.stdout, err: r.stderr, status: r.status };
}
test("check, list and explain bound the output without truncating the report", (t) => {
  const root = project(
    t,
    Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [
        "src/" + i + ".ts",
        'import "./missing"',
      ]),
    ),
  );
  const r = run(root, "check", "--json");
  assert.equal(r.status, 1, r.err);
  assert.ok(r.out.length <= 8192);
  const { total, next, findings } = JSON.parse(r.out);
  assert.equal(total, 400);
  assert.equal(findings.length, 10);
  assert.equal(
    JSON.parse(readFileSync(root + "/.colint/report.json", "utf8")).findings
      .length,
    total,
  );
  const page = JSON.parse(
    run(root, "list", "--cursor", String(next), "--json", "--limit", "2").out,
  );
  assert.equal(page.findings.length, 2);
  assert.notEqual(page.findings[0].id, findings[0].id);
  assert.match(
    run(root, "explain", findings[0].id).out,
    new RegExp(findings[0].file),
  );
  assert.equal(run(root, "check", "--invalid").status, 2);
});
test("the Git index excludes worktree fixes and unstaged breakage", (t) => {
  const root = project(t, {
    "start.ts": 'import "./missing.ts"',
    "colint.config.json": '{"entrypoints":["start.ts"]}',
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("add", ".");
  writeFileSync(root + "/start.ts", "");
  assert.equal(run(root, "check", "--staged").status, 1);
  git("add", "start.ts");
  writeFileSync(root + "/start.ts", 'import "./unstaged"');
  const r = run(root, "check", "--staged");
  assert.equal(r.status, 0, r.err);
  assert.match(readFileSync(root + "/start.ts", "utf8"), /unstaged/);
});
test("an offline report includes the full simulation and escapes imported text", (t) => {
  const root = project(t, {
    "src/page.ts": "import './shared/util.ts';import './</script>'",
    "src/shared/util.ts": "",
    "colint.config.ts": 'export default {entrypoints:["src/page.ts"]}',
  });
  const r = run(root, "report");
  assert.equal(r.status, 1, r.err);
  const html = readFileSync(root + "/.colint/report.html", "utf8");
  assert.ok(html.includes("src/util.ts"));
  assert.ok(html.includes("./\\u003c/script>"));
  assert.ok(!html.includes("./</script>"));
});
test(
  "watch refreshes the unchanged owner after an import is deleted",
  { timeout: 7000 },
  async (t) => {
    const { spawn } = await import("node:child_process");
    const { createInterface } = await import("node:readline");
    const root = project(t, {
      "a/x.ts": 'import "../shared/util.ts"',
      "b/y.ts": 'import "../shared/util.ts"',
      "shared/util.ts": "",
      "colint.config.ts": 'export default {entrypoints:["a/x.ts","b/y.ts"]}',
    });
    const child = spawn(process.execPath, [cli, "watch", "--json"], {
      cwd: root,
    });
    t.after(() => {
      child.kill();
    });
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    assert.equal(JSON.parse((await lines.next()).value!).total, 0);
    writeFileSync(root + "/b/y.ts", "");
    assert.equal(
      JSON.parse((await lines.next()).value!).findings[0].destination,
      "a/util.ts",
    );
    writeFileSync(
      root + "/colint.config.ts",
      'export default {entrypoints:["a/x.ts","b/y.ts","shared/util.ts"]}',
    );
    assert.equal(JSON.parse((await lines.next()).value!).total, 0);
  },
);
test("the index can resolve TypeScript paths into workspace dependencies", (t) => {
  const root = project(t, {
    "tsconfig.json":
      '{"compilerOptions":{"paths":{"example":["./packages/data/node_modules/example/index.d.ts"]}}}',
    "app.ts": 'import type {X} from "example"',
    "packages/data/package.json": '{"name":"data"}',
    "packages/data/node_modules/example/index.d.ts": "export type X=string",
    ".gitignore": "node_modules/\n.colint/",
    "colint.config.json": '{"entrypoints":["app.ts"]}',
  });
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  for (const opts of [[], ["--staged"]]) {
    const r = run(root, "check", ...opts);
    assert.equal(r.status, 0, r.err + r.out);
  }
});
test("filters accept equivalent paths and each run writes one generation", (t) => {
  const long = "x".repeat(120);
  const root = project(t, {
    ...Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [
        "src/" + long + i + ".ts",
        'import "./missing-' + long + '"',
      ]),
    ),
    "other/b.ts": 'import "./gone"',
  });
  const text = run(root, "check");
  assert.equal(text.status, 1, text.err);
  assert.ok(text.out.length <= 8192, String(text.out.length));
  for (const path of ["src", "./src/", root + "/src"]) {
    const r = run(root, "list", "--path", path, "--json");
    assert.equal(r.status, 0, r.err);
    const page = JSON.parse(r.out);
    assert.equal(page.matching, 120);
    assert.ok(page.findings.every((f: any) => f.file.startsWith("src/")));
  }
  assert.equal(run(root, "plan").status, 1);
  const read = (f: string) =>
    JSON.parse(readFileSync(root + "/.colint/" + f, "utf8")).generation;
  assert.equal(read("report.json"), read("plan.json"));
  run(root, "check");
  assert.notEqual(read("report.json"), read("plan.json"));
  const watch = run(root, "watch", "--out", resolve(root, ".."));
  assert.equal(watch.status, 2);
  assert.match(watch.err, /outside the project/);
});
test("a TypeScript policy reloads with the files that it imports", async (t) => {
  const { loadPolicy } = await import("./config.ts");
  const root = project(t, {
    "colint.config.mts":
      'import {rules} from "./policy/rules.ts"\nexport default {rules}',
    "policy/rules.ts": 'export const rules = {orphan: "off"}',
  });
  const policy = root + "/colint.config.mts";
  const first = loadPolicy(root, policy);
  assert.deepEqual(first.config.rules, { orphan: "off" });
  assert.ok(first.files.includes(resolve(root, "policy/rules.ts")));
  writeFileSync(
    root + "/policy/rules.ts",
    'export const rules = {orphan: "error"}',
  );
  assert.deepEqual(loadPolicy(root, policy).config.rules, { orphan: "error" });
  writeFileSync(root + "/policy/rules.ts", "export const = 1");
  assert.throws(() => loadPolicy(root, policy), /Cannot load policy/);
});
test("the staged check uses the committed tree and rejects unsupported states", (t) => {
  const { mkdirSync, symlinkSync, existsSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const root = project(t, {
    "start.ts": 'import "./lib.ts"',
    "lib.ts": "",
    "later.ts": "",
    "policy.json": '{"entrypoints":["start.ts"]}',
    "sub/keep.ts": "",
  });
  symlinkSync("policy.json", root + "/colint.config.json");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("add", "start.ts", "lib.ts", "policy.json", "colint.config.json");
  git("add", "-N", "later.ts");
  git("update-index", "--skip-worktree", "start.ts");
  const stale = tmpdir() + "/colint-index-999999999-test";
  mkdirSync(stale, { recursive: true });
  const r = run(root, "check", "--staged");
  assert.equal(r.status, 0, r.err + r.out);
  assert.ok(!existsSync(stale));
  assert.equal(run(root + "/sub", "check", "--staged").status, 2);
  symlinkSync("lib.ts", root + "/link.ts");
  git("add", "link.ts");
  const link = run(root, "check", "--staged");
  assert.equal(link.status, 2);
  assert.match(link.err, /symlink link.ts/);
});
