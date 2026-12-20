import { type TestContext } from "node:test";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
export function project(t: TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "colint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [f, s] of Object.entries({ "package.json": "{}", ...files })) {
    const p = join(root, f);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, s);
  }
  return root;
}
