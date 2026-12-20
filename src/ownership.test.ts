import { test } from "node:test";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
import { check } from "./index.ts";

test("a shared file needs consumers in distinct scopes", (t) => {
  const root = project(t, {
    "checkout/app.ts": 'import "./shared/money.ts"',
    "checkout/shared/money.ts": "export const price=1",
  });
  const result = check(root, { entrypoints: ["checkout/app.ts"] });
  assert.deepEqual(
    result.findings.map((x) => [x.rule, x.file, x.destination]),
    [["unnecessary-sharing", "checkout/shared/money.ts", "checkout/money.ts"]],
  );
});

test("only a shared branch can serve its siblings and their descendants", (t) => {
  const files = {
    "src/root.ts": 'import "./a/deep/page.js";import "./other/work.ts"',
    "src/a/deep/page.ts":
      'import "../../root.ts";import "../../other/work.ts";import "../../shared/ui/icon.ts";import "../shared/state.ts"',
    "src/other/work.ts":
      'import "../shared/ui/icon.ts";import "../a/shared/state.ts"',
    "src/shared/ui/icon.ts": 'import "../../other/work.ts"',
    "src/a/shared/state.ts": "",
  };
  const r = check(project(t, files));
  assert.deepEqual(
    r.findings
      .filter((x) => x.rule === "directory-visibility")
      .map((x) => [x.file, x.target])
      .sort(),
    [
      ["src/a/deep/page.ts", "src/root.ts"],
      ["src/a/deep/page.ts", "src/other/work.ts"],
      ["src/other/work.ts", "src/a/shared/state.ts"],
      ["src/shared/ui/icon.ts", "src/other/work.ts"],
    ].sort(),
  );
  assert.ok(!r.findings.some((x) => x.rule === "unresolved"));
});
test("recompute ownership after simulated moves and keep the source untouched", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "src/checkout/payment/card.ts": 'import "../../shared/format.ts"',
    "src/checkout/payment/pix.ts": 'import "../../shared/format.ts"',
    "src/shared/format.ts": 'import "./currency.ts"',
    "src/shared/currency.ts": "",
  });
  const cfg = { entrypoints: ["src/checkout/payment/{card,pix}.ts"] };
  const result = plan(root, cfg);
  assert.deepEqual(result.moves.map((m) => m.to).sort(), [
    "src/checkout/payment/currency.ts",
    "src/checkout/payment/format.ts",
  ]);
  assert.equal(result.after.findings.length, 0);
  assert.equal(result.stable, true);
  assert.deepEqual(check(root, cfg).findings, result.before.findings);
});
test("the incremental graph agrees with a fresh scan after the last external consumer is removed", async (t) => {
  const { Session } = await import("./index.ts");
  const { writeFileSync } = await import("node:fs");
  const root = project(t, {
    "shared/common.ts": "",
    "a/x.ts": 'import "../shared/common.ts"',
    "b/y.ts": 'import "../shared/common.ts"',
  });
  const s = new Session(root, { entrypoints: ["a/**", "b/**"] });
  assert.equal(s.check().findings.length, 0);
  writeFileSync(root + "/a/x.ts", "");
  const updated = s.update(["a/x.ts"]);
  assert.deepEqual(updated, check(root, { entrypoints: ["a/**", "b/**"] }));
  assert.equal(updated.findings[0].destination, "b/common.ts");
});
test("two files cannot move to the same path", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "first/price.ts": "",
    "second/price.ts": "",
    "basket/entry.ts": 'import "../first/price.ts";import "../second/price.ts"',
  });
  const result = plan(root, { entrypoints: ["basket/entry.ts"] });
  assert.deepEqual(result.moves, []);
  assert.match(result.risks.join(" "), /Collision at basket\/price.ts/);
  assert.deepEqual(result.before, result.after);
});
test("a scoped shared directory can serve two branches without exposing private files", (t) => {
  const root = project(t, {
    "feature/common/format.ts": "",
    "feature/view/cart.ts": 'import "../common/format.ts"',
    "feature/model/order.ts": 'import "../common/format.ts"',
    "admin/users.ts": 'import "../feature/common/format.ts"',
  });
  const r = check(root, {
    entrypoints: ["**/*.ts"],
    overrides: [
      { files: ["feature/**"], colocation: { sharedDirectories: ["common"] } },
    ],
  });
  assert.deepEqual(
    r.findings.map((f) => [f.rule, f.file]),
    [["directory-visibility", "admin/users.ts"]],
  );
});
test("development files are not production consumers", (t) => {
  const root = project(t, {
    "scripts/build.ts": 'import "../src/helper.ts"',
    "src/helper.ts": "",
  });
  assert.deepEqual(
    check(root)
      .findings.filter((f) => f.rule === "orphan")
      .map((f) => f.file),
    ["src/helper.ts"],
  );
});
test("placement uses the colocation policy of the consumers", (t) => {
  const root = project(t, {
    "src/a/page.ts": 'import "../common/util.ts"',
    "src/b/page.ts": 'import "../common/util.ts"',
    "src/common/util.ts": "",
  });
  const r = check(root, {
    entrypoints: ["src/*/page.ts"],
    overrides: [
      {
        files: ["src/{a,b}/**"],
        colocation: { sharedDirectories: ["common"] },
      },
    ],
  });
  assert.deepEqual(r.findings, []);
});
test("an ignored file at the destination blocks the move", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "checkout/app.ts": 'import "./shared/money.ts"',
    "checkout/shared/money.ts": "",
    "checkout/money.ts": "",
  });
  const result = plan(root, {
    entrypoints: ["checkout/app.ts"],
    ignore: ["checkout/money.ts"],
  });
  assert.deepEqual(result.moves, []);
  assert.match(
    result.risks.join(" "),
    /Occupied destination checkout\/money.ts/,
  );
});
test("session updates accept source files named config.ts and reject other paths", async (t) => {
  const { Session } = await import("./index.ts");
  const { writeFileSync } = await import("node:fs");
  const root = project(t, {
    "src/main.ts": 'import "./config.ts"',
    "src/config.ts": "",
    "colint.config.json": '{"entrypoints":["src/main.ts"]}',
  });
  const s = new Session(root);
  assert.equal(s.check().findings.length, 0);
  writeFileSync(root + "/src/config.ts", "const = 1");
  const r = s.update(["src/config.ts", "src/config.ts"]);
  assert.deepEqual(
    r.findings.map((f) => f.rule),
    ["parse"],
  );
  assert.throws(() => s.update(["colint.config.json"]));
  assert.throws(() => s.update(["src/new.ts"]));
});
