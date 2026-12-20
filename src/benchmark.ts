import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { performance } from "node:perf_hooks";
import { Session, check } from "./index.ts";
import { loadConfig } from "./config.ts";
import plugin from "./plugin.ts";
const cli = resolve("dist/cli.js");
const temp = mkdtempSync(join(tmpdir(), "colint-bench-"));
const reps = Number(process.env.REPS ?? 5);
function timed(fn: () => unknown) {
  const start = performance.now();
  fn();
  return Math.round((performance.now() - start) * 100) / 100;
}
function evaluate(root: string, config?: string) {
  const cfg = loadConfig(root, config);
  const out = join(temp, "reports");
  const run = (...extra: string[]) => {
    const r = spawnSync(
      process.execPath,
      [
        cli,
        "check",
        "--json",
        "--root",
        root,
        "--out",
        out,
        ...(config ? ["--config", config] : []),
        ...extra,
      ],
      { encoding: "utf8" },
    );
    if (![0, 1].includes(r.status ?? -1)) throw Error(r.stderr);
    JSON.parse(r.stdout);
  };
  const cold: number[] = [],
    warm: number[] = [];
  for (let i = 0; i < reps; i++) {
    cold.push(timed(() => run("--fresh")));
    warm.push(timed(() => run()));
  }
  const s = new Session(root, cfg);
  const result = s.check(),
    files = s.p.files;
  if (
    !isDeepStrictEqual(
      result.findings,
      JSON.parse(readFileSync(join(out, "report.json"), "utf8")).findings,
    )
  )
    throw Error("Cache mismatch");
  const edits: number[] = [],
    editor: number[] = [];
  const pluginStart = performance.now();
  for (const [file, requests] of s.sources) {
    editor.push(
      timed(() => {
        const rule = plugin.rules.boundaries.create({
          options: [{ config }],
          cwd: root,
          filename: join(root, file),
          report() {},
        });
        for (const request of requests)
          rule.ImportDeclaration?.({
            source: request.dynamic
              ? { type: "Identifier" }
              : { type: "Literal", value: request.spec },
            importKind: request.typeOnly ? "type" : "value",
          });
      }),
    );
  }
  const pluginMs = performance.now() - pluginStart;
  const targets = Array.from(
    { length: 30 },
    (_, i) => files[Math.floor((i * files.length) / 30)],
  );
  let last = result;
  for (const f of targets)
    edits.push(
      timed(() => {
        last = s.update([f]);
      }),
    );
  if (!isDeepStrictEqual(last, check(root, cfg)))
    throw Error("Incremental mismatch");
  function stats(ms: number[]) {
    const sorted = ms.toSorted((a, b) => a - b);
    return {
      n: ms.length,
      median: sorted[Math.floor(ms.length / 2)],
      p95: sorted[Math.ceil(ms.length * 0.95) - 1],
      max: sorted.at(-1),
    };
  }
  return {
    files: files.length,
    requests: result.requests,
    findings: result.findings.length,
    cold: stats(cold),
    warm: stats(warm),
    incremental: stats(edits),
    editorReplay: stats(editor),
    pluginMs,
    raw: { cold, warm, edits },
  };
}
try {
  let real;
  if (process.argv[2])
    real = evaluate(
      resolve(process.argv[2]),
      process.argv[3] ? resolve(process.argv[3]) : undefined,
    );
  const synthetic = join(temp, "synthetic");
  mkdirSync(synthetic);
  writeFileSync(join(synthetic, "package.json"), "{}");
  for (let i = 0; i < 2000; i++) {
    const dir = join(synthetic, "feature-" + i);
    for (const part of ["shared", "a", "b"])
      mkdirSync(join(dir, part), { recursive: true });
    writeFileSync(
      join(dir, "index.ts"),
      'import "./a/app.ts";import "./b/app.ts"',
    );
    writeFileSync(join(dir, "shared/contract.ts"), "export type Value=number");
    for (const part of ["a", "b"]) {
      writeFileSync(
        join(dir, part, "app.ts"),
        'import type {Value} from "../shared/contract.ts";import "./util.ts"',
      );
      writeFileSync(join(dir, part, "util.ts"), "export const number=1");
    }
  }
  const scale = evaluate(synthetic);
  console.log(
    JSON.stringify({ node: process.version, unit: "ms", real, scale }, null, 2),
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
