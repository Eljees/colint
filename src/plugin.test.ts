import { test } from "node:test";
import assert from "node:assert/strict";
import { project } from "./fixture.ts";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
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
