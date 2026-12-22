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
  assert.match(
    result.risks.map((r) => r.message).join(" "),
    /Collision at basket\/price.ts/,
  );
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
    check(root, { entrypoints: ["scripts/build.ts"] })
      .findings.filter((f) => f.rule === "orphan")
      .map((f) => f.file),
    ["src/helper.ts"],
  );
});
test("production consumers place a development module that tests also use", (t) => {
  const files = {
    "src/mock/engine.ts": "",
    "src/mock/engine.test.ts": 'import "./engine.ts"',
    "src/shared/load.ts": 'import "../mock/engine.ts"',
    "src/pages/list.ts": 'import "../shared/load.ts"',
    "src/admin/users.ts": 'import "../shared/load.ts"',
    "e2e/upload.spec.ts": 'import "../src/mock/engine.ts"',
  };
  const cfg = {
    entrypoints: ["src/{pages,admin}/*.ts"],
    development: ["src/**/mock/**"],
  };
  const placement = (tree: Record<string, string>) =>
    check(project(t, tree), cfg)
      .findings.filter((f) => f.rule === "placement")
      .map((f) => [f.file, f.destination, f.consumers]);
  assert.deepEqual(placement(files), [
    ["src/mock/engine.ts", "src/shared/engine.ts", ["src/shared/load.ts"]],
  ]);
  assert.deepEqual(
    placement({
      "src/shared/mock/engine.ts": "",
      "src/shared/load.ts": 'import "./mock/engine.ts"',
      "src/pages/list.ts":
        'import "../shared/load.ts";import "../shared/mock/engine.ts"',
      "src/admin/users.ts": 'import "../shared/load.ts"',
      "e2e/upload.spec.ts": 'import "../src/shared/mock/engine.ts"',
    }),
    [],
  );
});
test("a development module can stay where production and tests share it", (t) => {
  const root = project(t, {
    "src/store-fake.ts": "",
    "src/memory/store.ts": 'import "../store-fake.ts"',
    "src/card/card.test.ts": 'import "../store-fake.ts"',
    "src/coin/coin.test.ts": 'import "../store-fake.ts"',
  });
  assert.deepEqual(
    check(root, {
      tests: ["**/*.test.ts", "**/*-fake.ts"],
      colocation: { ancestorImports: "allow" },
    })
      .findings.filter((f) => f.rule === "placement")
      .map((f) => [f.file, f.destination]),
    [],
  );
});
test("tests place a development module that production does not use", (t) => {
  const root = project(t, {
    "src/mock/server.ts": "",
    "src/orders/list.test.ts": 'import "../mock/server.ts"',
  });
  assert.deepEqual(
    check(root, { development: ["src/mock/**"] })
      .findings.filter((f) => f.rule === "placement")
      .map((f) => [f.file, f.destination]),
    [["src/mock/server.ts", "src/orders/server.ts"]],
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
    result.risks.map((r) => r.message).join(" "),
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
test("placement picks a place that every consumer policy permits", (t) => {
  const root = project(t, {
    "src/a/page.ts": 'import "../other/util.ts"',
    "src/b/page.ts": 'import "../other/util.ts"',
    "src/other/util.ts": "",
  });
  const r = check(root, {
    entrypoints: ["src/*/page.ts"],
    overrides: [
      {
        files: ["src/a/**"],
        colocation: {
          sharedDirectories: ["common", "shared"],
          ancestorImports: "shared-only",
        },
      },
      { files: ["src/b/**"], colocation: { sharedDirectories: ["common"] } },
    ],
  });
  assert.deepEqual(
    r.findings
      .filter((f) => f.rule === "placement")
      .map((f) => [f.file, f.destination]),
    [["src/other/util.ts", "src/common/util.ts"]],
  );
});
test("a file that every consumer can see under different policies stays in place", (t) => {
  const root = project(t, {
    "src/a/page.ts": 'import "../common/util.ts"',
    "src/b/page.ts": 'import "../common/util.ts"',
    "src/common/util.ts": "",
  });
  const r = check(root, {
    entrypoints: ["src/*/page.ts"],
    overrides: [
      { files: ["src/a/**"], colocation: { sharedDirectories: ["common"] } },
      {
        files: ["src/b/**"],
        colocation: { sharedDirectories: ["common", "shared"] },
      },
    ],
  });
  assert.deepEqual(r.findings, []);
});
test("placement goes deeper when a consumer is inside the shared branch", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "case/app.ts": 'import "./old/util.ts"',
    "case/shared/feature/page.ts": 'import "../../old/util.ts"',
    "case/old/util.ts": "",
  });
  const r = plan(root, {
    entrypoints: ["case/app.ts", "case/shared/feature/page.ts"],
  });
  assert.equal(r.moves.length, 1);
  assert.match(r.moves[0].to, /^case\/shared\//);
  assert.deepEqual(r.after.findings, []);
  assert.deepEqual(r.risks, []);
});
test("the planner keeps every member of a cycle in place", async (t) => {
  const { plan } = await import("./index.ts");
  const files = {
    "x/a.ts": 'import "./b.ts";import "../other/c.ts"',
    "x/b.ts": 'import "./a.ts"',
    "other/c.ts": 'import "../x/b.ts"',
  };
  for (const rules of [{}, { cycle: "off" as const }]) {
    const r = plan(project(t, files), { entrypoints: ["x/a.ts"], rules });
    assert.ok(
      r.before.findings.some((f) => f.file === "other/c.ts"),
      JSON.stringify(r.before.findings),
    );
    assert.deepEqual(r.moves, []);
    assert.match(r.risks.map((r) => r.message).join(" "), /of other\/c.ts/);
  }
});
test("a file at a required shared directory path blocks the move", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "feature/a/x.ts": 'import "../../other/util.ts"',
    "feature/b/y.ts": 'import "../../other/util.ts"',
    "other/util.ts": "",
    "feature/shared": "",
  });
  const r = plan(root, {
    entrypoints: ["feature/a/x.ts", "feature/b/y.ts"],
    ignore: ["feature/shared"],
  });
  assert.deepEqual(r.moves, []);
  assert.match(
    r.risks.map((r) => r.message).join(" "),
    /Occupied destination feature\/shared\/util.ts/,
  );
});
test("the planner lists the imports to review, including context aliases", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "src/feature/app.ts": 'import "./shared/u.ts"',
    "src/feature/shared/u.ts": 'import "lib/v.ts"',
    "src/feature/shared/v.ts": "",
    "packages/lib/package.json": '{"name":"lib"}',
  });
  const r = plan(root, {
    entrypoints: ["src/feature/app.ts", "src/feature/shared/v.ts"],
    overrides: [
      {
        files: ["src/feature/shared/**"],
        aliases: { lib: "src/feature/shared" },
      },
    ],
  });
  assert.deepEqual(r.moves, [
    { from: "src/feature/shared/u.ts", to: "src/feature/u.ts" },
  ]);
  assert.deepEqual(
    r.updates.map((u) => [u.file, u.spec, u.source, u.target]),
    [
      [
        "src/feature/app.ts",
        "./shared/u.ts",
        "src/feature/app.ts",
        "src/feature/u.ts",
      ],
      [
        "src/feature/shared/u.ts",
        "lib/v.ts",
        "src/feature/u.ts",
        "src/feature/shared/v.ts",
      ],
    ],
  );
});
test("an exception for an unresolved import does not unlock its move", async (t) => {
  const { plan } = await import("./index.ts");
  const root = project(t, {
    "checkout/app.ts": 'import "./shared/loader.ts"',
    "checkout/shared/loader.ts":
      'export const load = (n: string) => import("./plugins/" + n + ".ts")',
  });
  const r = plan(root, {
    entrypoints: ["checkout/app.ts"],
    exceptions: [
      {
        rule: "unresolved",
        from: "checkout/**",
        to: "**",
        reason: "Plugins load by name.",
      },
    ],
  });
  assert.deepEqual(r.moves, []);
  assert.match(
    r.risks.map((r) => r.message).join(" "),
    /checkout\/shared\/loader.ts/,
  );
});
test("session updates reject TypeScript policy files and keep state after a failed read", async (t) => {
  const { Session } = await import("./index.ts");
  const { writeFileSync, rmSync } = await import("node:fs");
  const root = project(t, {
    "colint.config.ts":
      'import {rules} from "./policy/rules.ts"; export default {entrypoints:["src/*.ts"], rules}',
    "policy/rules.ts": "export const rules = {}",
    "src/a.ts": "const = 1",
    "src/b.ts": "const = 2",
  });
  const s = new Session(root);
  assert.throws(() => s.update(["colint.config.ts"]), /new session/);
  assert.throws(() => s.update(["policy/rules.ts"]), /new session/);
  writeFileSync(root + "/src/a.ts", "");
  rmSync(root + "/src/b.ts");
  assert.throws(() => s.update(["src/a.ts", "src/b.ts"]));
  assert.deepEqual(
    s
      .check()
      .findings.filter((f) => f.rule === "parse")
      .map((f) => f.file),
    ["src/a.ts", "src/b.ts"],
  );
});
test("with ancestor imports allowed, a shared directory serves consumers in many directories", (t) => {
  const root = project(t, {
    "src/routes/page.ts": 'import "../shared/i18n/messages.ts"',
    "src/components/card.ts": 'import "../shared/i18n/messages.ts"',
    "src/shared/i18n/messages.ts": "",
    "src/one/view.ts": 'import "../shared/alone.ts"',
    "src/one/deep/part.ts": 'import "../../shared/alone.ts"',
    "src/shared/alone.ts": "",
    "src/two/view.ts": 'import "./shared/local.ts"',
    "src/two/shared/local.ts": "",
  });
  const r = check(root, {
    entrypoints: [
      "src/{routes/page,components/card,one/view,one/deep/part,two/view}.ts",
    ],
    colocation: { ancestorImports: "allow" },
  });
  assert.deepEqual(
    r.findings.map((f) => [f.rule, f.file, f.destination]),
    [
      ["unnecessary-sharing", "src/shared/alone.ts", "src/one/alone.ts"],
      ["unnecessary-sharing", "src/two/shared/local.ts", "src/two/local.ts"],
    ],
  );
});
