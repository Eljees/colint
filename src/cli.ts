#!/usr/bin/env node
import { html } from "./report.ts";
import { staged } from "./staged.ts";
import { parseArgs } from "node:util";
import { join, resolve, relative } from "node:path";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import {
  Session,
  type Report,
  type Finding,
  type Cache,
  type Plan,
} from "./index.ts";
import { pathToFileURL } from "node:url";
import { configPath, loadConfig } from "./config.ts";
import { inside } from "./visibility.ts";
const help = `colint [check|list|explain ID|plan|report|watch] [options]
--root DIR    Project (default cwd)    --config FILE   TypeScript or JSON policy
--out DIR     Reports (.colint)        --staged        Check the Git index
--workspace DIR | --path PATH | --rule RULE | --cursor OFFSET | --limit N
--json        Bounded JSON             --all           Explicit full output
--fresh       Skip the parse cache     --help          Show usage
Exit status 0 clean, 1 violations, 2 execution error. Filters only change display.`;
async function main() {
  const {
    values: o,
    positionals: [cmd = "check", id, ...extra],
  } = parseArgs({
    options: {
      root: { type: "string" },
      config: { type: "string" },
      out: { type: "string" },
      staged: { type: "boolean" },
      limit: { type: "string" },
      cursor: { type: "string" },
      workspace: { type: "string" },
      path: { type: "string" },
      rule: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      fresh: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (o.help) {
    console.log(help);
    return;
  }
  if (
    !["check", "plan", "report", "watch", "explain", "list"].includes(cmd) ||
    extra.length ||
    (cmd === "explain") !== !!id ||
    (o.staged && cmd !== "check")
  )
    throw Error(help);
  const root = resolve(o.root ?? "."),
    out = resolve(o.out ?? join(root, ".colint"));
  const report = join(out, "report.json"),
    cacheFile = join(out, "cache.json");
  const limit = Number(o.limit ?? 10),
    cursor = Number(o.cursor ?? 0);
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(cursor) ||
    cursor < 0
  )
    throw Error("Invalid page size or cursor");
  function save(file: string, data: unknown) {
    mkdirSync(out, { recursive: true });
    const path = join(out, file),
      tmp = path + "." + process.pid + ".tmp";
    writeFileSync(tmp, typeof data === "string" ? data : JSON.stringify(data), {
      mode: 0o600,
    });
    renameSync(tmp, path);
  }
  function show(result: Report, info: Record<string, unknown> = {}) {
    const filtered = result.findings.filter(
      (f) =>
        (!o.rule || f.rule === o.rule) &&
        (!o.workspace || f.workspace === o.workspace) &&
        (!o.path || inside(f.file, o.path)) &&
        (!id || id === f.id),
    );
    if (id && !filtered.length)
      throw Error("Unknown finding. Run colint list to see current IDs.");
    const counts: Record<string, number> = {};
    for (const f of filtered) counts[f.rule] = (counts[f.rule] ?? 0) + 1;
    const page: Partial<Finding>[] = [];
    const meta = {
      ...info,
      files: result.files,
      total: result.findings.length,
      matching: filtered.length,
      counts,
      report,
    };
    let used = Buffer.byteLength(JSON.stringify(meta)) + 320;
    for (const f of filtered.slice(
      cursor,
      o.all ? undefined : cursor + limit,
    )) {
      const cost = Buffer.byteLength(JSON.stringify(f)) + 2;
      if (!o.all && used + cost > 7950) {
        if (!page.length)
          page.push({
            id: f.id,
            rule: f.rule,
            file: f.file.slice(0, 300),
            line: f.line,
            message:
              "Large finding. Use explain " +
              f.id +
              " --all for full evidence.",
          });
        break;
      }
      used += cost;
      page.push(f);
    }
    const next =
      cursor + page.length < filtered.length ? cursor + page.length : null;
    if (o.json) {
      console.log(JSON.stringify({ ...meta, findings: page, next }));
      return;
    }
    const lines = [
      result.findings.length +
        " errors in " +
        result.files +
        " files scanned. " +
        filtered.length +
        " match.",
      Object.entries(counts)
        .map(([r, n]) => r + " " + n)
        .join(" | "),
    ];
    for (const f of page) {
      lines.push(
        f.id +
          " " +
          f.rule +
          " " +
          f.file +
          ":" +
          f.line +
          (f.target ? " → " + f.target : ""),
        f.message ?? "",
      );
      if (f.destination) lines.push("Suggested location " + f.destination);
      if (f.consumers) lines.push("Consumers " + f.consumers.join(", "));
      if (f.cycle) lines.push(f.cycle.join(" → "));
    }
    for (const [key, value] of Object.entries(info))
      lines.push(key + " " + value);
    lines.push("Report " + report);
    if (next !== null)
      lines.push(
        "Next cursor " +
          next +
          ". Run colint list with the same filters and --cursor " +
          next +
          ".",
      );
    console.log(lines.filter(Boolean).join("\n"));
  }
  if (cmd === "list" || cmd === "explain") {
    const saved = JSON.parse(readFileSync(report, "utf8"));
    if (saved.root !== root) throw Error("Report belongs to a different root");
    show(saved);
    return;
  }
  const cache: Cache = new Map();
  if (!o.fresh && !o.staged && existsSync(cacheFile)) {
    try {
      const saved = JSON.parse(readFileSync(cacheFile, "utf8"));
      if (saved.root === root && saved.format === 2)
        for (const [key, value] of saved.entries) cache.set(key, value);
    } catch {}
  }
  const session = (dir: string) =>
    new Session(dir, loadConfig(dir, o.config), cache);
  function publish(r: Report, plan?: Plan) {
    save("report.json", { root, staged: !!o.staged, ...r });
    if (!o.staged) save("cache.json", { format: 2, root, entries: [...cache] });
    if (plan) save("plan.json", plan);
    show(
      r,
      plan
        ? {
            moves: plan.moves.length,
            updates: plan.updates.length,
            remaining: plan.after.findings.length,
            stable: plan.stable,
            risks: plan.risks.length,
            plan: join(out, "plan.json"),
          }
        : {},
    );
    process.exitCode = r.findings.length ? 1 : 0;
  }
  if (o.staged) {
    publish(
      staged(root, o.config, (dir, cfg) =>
        new Session(dir, loadConfig(dir, cfg)).check(),
      ),
    );
    return;
  }
  if (cmd === "watch") {
    const { watch } = await import("chokidar");
    const extra = o.config ? resolve(o.config) : undefined;
    if (out === root)
      throw Error("Use a dedicated report folder for watch mode.");
    let generation = 0;
    const watcher = watch(extra ? [root, extra] : root, {
      ignoreInitial: true,
      ignored: (path) =>
        path !== extra &&
        (inside(path, out) ||
          relative(root, path)
            .split("/")
            .some((part) =>
              [
                "node_modules",
                ".git",
                ".colint",
                "dist",
                ".venv",
                ".turbo",
                "coverage",
                ".output",
              ].includes(part),
            )),
    });
    await new Promise<void>((done, reject) => {
      watcher.once("ready", done);
      watcher.once("error", reject);
    });
    let current: Session;
    try {
      current = session(root);
    } catch (err) {
      await watcher.close();
      throw err;
    }
    const edits = new Set<string>();
    let timer: NodeJS.Timeout | undefined,
      rebuild = false;
    watcher.on("all", (kind, path) => {
      const file = relative(root, path);
      if (
        kind !== "change" ||
        !current.sources.has(file) ||
        file.endsWith("config.ts") ||
        path === extra
      )
        rebuild = true;
      edits.add(file);
      clearTimeout(timer);
      const version = ++generation;
      timer = setTimeout(async () => {
        try {
          if (rebuild) {
            const file = configPath(root, o.config);
            if (file?.endsWith(".ts")) {
              const url = pathToFileURL(file);
              url.searchParams.set("revision", String(version));
              const mod = await import(url.href);
              if (version !== generation) return;
              current = new Session(root, mod.default ?? mod, cache);
            } else current = session(root);
            publish(current.check());
          } else publish(current.update([...edits]));
          rebuild = false;
        } catch (err) {
          if (version !== generation) return;
          console.error(String(err).slice(0, 2000));
          rebuild = true;
          process.exitCode = 2;
        }
        edits.clear();
      }, 35);
    });
    publish(current.check());
    return;
  }
  const s = session(root);
  if (cmd === "plan" || cmd === "report") {
    const result = s.plan();
    if (cmd === "report") save("report.html", html(result, root));
    publish(result.before, result);
  } else publish(s.check());
}
main().catch((e) => {
  console.error("Colint failed. " + String(e.message).slice(0, 2000));
  process.exitCode = 2;
});
