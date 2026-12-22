# Colint

Colint checks module boundaries in JavaScript and TypeScript. Use the Oxlint plugin for feedback on an import. Use the CLI for the full project, including the consumers of each file. Both use the same policy. All findings are errors.

## Start

Use Node.js 24 or later on Linux. Run these commands from this checkout.

```sh
npm ci
npm test
node dist/cli.js check
node dist/cli.js report --root ../my-project --config ./policy.json --out .colint/my-project
```

The last command requires a project and a policy file. Omit `--config` to load `colint.config.ts`, then `colint.config.json`, from the project root. If neither exists, Colint uses the defaults. The CLI resolves explicit paths from the working directory. Use a trusted TypeScript configuration. Node executes it.

To use the private package in a different repository, run `npm pack` here after the build. Install the local archive as a development dependency there. Add `.colint/` to the project's Git ignore file. Use the installed binary. The package name is `@local/colint`.

## Run the checks

| Command                                         | Result                                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `colint check`                                  | Check the full project. Save the complete result in `.colint/report.json`.                                                                                                                                                                                                      |
| `colint check --staged`                         | Check a temporary copy of the complete Git index. Use installed dependencies and the staged project configuration.                                                                                                                                                              |
| `colint watch`                                  | Parse changed files again. Recheck the graph. Rebuild the session after additions, deletions or policy changes. The report directory must be outside the project. Watch does not see changes to the Git index only (`git add -f`, `git rm --cached`). Restart watch after them. |
| `colint list --rule placement --limit 5 --json` | Read a page from the saved report. Use the returned `next` value with `--cursor`.                                                                                                                                                                                               |
| `colint explain ID`                             | Show the evidence for one finding in the saved report.                                                                                                                                                                                                                          |
| `colint plan`                                   | Save the current report and a simulation in `.colint/plan.json`.                                                                                                                                                                                                                |
| `colint plan --apply`                           | Move the files of the saved plan and change their import specifiers. Then check again.                                                                                                                                                                                          |
| `colint plan --apply --dry-run`                 | Show the moves and the specifier changes. Change no file.                                                                                                                                                                                                                       |
| `colint report`                                 | Also create a self-contained `.colint/report.html`. Open it locally.                                                                                                                                                                                                            |

Checks return 0 for success, 1 for findings, and 2 for execution errors. The simulation uses the current findings for its exit status. List and explain return 0 on a successful read. Select a report directory with `--out`. Use separate directories to retain multiple runs. Only plan and report update the simulation. Each run writes a new `generation` value in `report.json` and `plan.json`. The plan applies to the report only when the two values are equal. Reports contain project paths and dependency data.

For agents, start with `check --json`. Output defaults to ten findings and a budget of about 8 KB. Use `--limit 0` to get only the summary and the counts. The exit status does not change. Use `list --workspace apps/shop`, `--path src/cart` or `--rule` to narrow the results. Filters do not change the check status. IDs include the rule, file, target, proposed path and occurrence number. Line changes alone do not change an ID. Use `explain ID --all` for large records. Reserve `--all` for explicit full output.

Use `colint check --staged` in the pre-commit hook and `colint check --fresh` in CI. Run both at the repository root. Do not pass a list of changed files. A removed import can change ownership in an unchanged file. The staged check requires Git, temporary disk space and installed dependencies. It checks the tree that a commit records, so it excludes intent-to-add files. It includes files outside a sparse checkout. It rejects unresolved merges. Colint does not check source symlinks; it checks the file that a symlink points to. It does not include submodules. A policy outside the repository uses its current disk contents. After a cancelled check, the next staged check removes the old temporary copy.

## Configure Oxlint

Merge these fields into the root Oxlint configuration after you install the archive.

```json
{
  "jsPlugins": [{ "name": "colint", "specifier": "@local/colint/oxlint" }],
  "rules": { "colint/boundaries": "error" }
}
```

Run Oxlint from the project root. If the plugin cannot load the policy, it reports one `[policy]` error and skips the checks. To select a file, use `["error", {"config":"policy.json"}]`. The plugin resolves its optional `root` from the Oxlint working directory and `config` from that root. It checks application isolation, layers, public APIs, declared dependencies, production imports of test and development files, directory visibility and unresolved imports. It caches project metadata for up to five seconds per process. Use the CLI to enforce every rule. An Oxlint suppression cannot suppress a CLI finding.

## Set a policy

Use the [JSON schema](schema.json) or import `defineConfig` from `@local/colint` in a TypeScript file. This example uses project-specific names.

```json
{
  "workspaces": {
    "products": ["apps/*"],
    "modules": ["packages/*"],
    "tools": [".", "tools/*"]
  },
  "applications": ["products"],
  "boundaries": { "products": ["modules"], "modules": ["modules"] },
  "layers": {
    "view": ["apps/*/src/ui/**"],
    "domain": ["apps/*/src/domain/**"]
  },
  "layerImports": { "domain": [], "view": ["domain"] },
  "entrypoints": ["**/src/main.ts", "**/*.config.ts"],
  "routes": { "roots": ["apps/*/src/routes"], "ignorePrefix": "-" },
  "generated": ["**/routeTree.gen.ts"],
  "colocation": {
    "sharedDirectories": ["shared"],
    "ancestorImports": "shared-only",
    "descendantImports": "allow"
  },
  "overrides": [
    { "files": ["apps/shop/**"], "aliases": { "@": "apps/shop/src" } }
  ]
}
```

Paths use forward slashes and root-relative picomatch patterns. Each package manifest starts a workspace. The nearest manifest owns a file. Without a custom map, `apps/*` has the role `applications` and `packages/*` has the role `libraries`. The default terminal role is `applications`. Set `applications` when you rename it. Role and layer names are independent. Overlapping roles or overlapping layers are configuration errors.

- **application-isolation** blocks all other workspaces from importing an application, including libraries, scripts and tests. A public export does not override this rule.
- **layer** checks the allowed destination roles in `boundaries` for cross-workspace imports. It also checks `layerImports` between distinct file layers. Unclassified endpoints and omitted source policies have no allowlist constraint.
- **public-api** requires a package export across workspaces. A relative path or an alias into another workspace fails this check. A self-reference still has to pass local visibility. **broad-export** reports the unrestricted `./*` key.
- **dependency** requires a declaration of each imported workspace. Production can use dependencies, peer dependencies or optional dependencies. Tests and development files can also use development dependencies.
- **development-import** reports a production file that imports a test or development file. The default level is `"error"`. The finding gives the two files and the line. An import from a test or development file is not a finding. A dynamic import is a finding, because production loads the file at run time. A type-only import is a finding, because it makes a production type depend on test code. The rule does not check `new URL` paths. Move the code that production needs to a production module. For an intended seam, such as a demo mode that runs a fake store, use an exception with a reason. The exception hides one edge, and **unused-exception** reports it when the import goes.
- **directory-visibility** permits files in the same directory and any descendant. For example, `orders/index.ts` can compose `orders/pay/card.ts`. That card can use `orders/shared/money.ts` and `orders/pay/fields.ts`. It cannot use `orders/refunds/form.ts`, `orders/index.ts` or `orders/refunds/shared/tax.ts`. A shared branch serves its parent's subtree. The same rules apply inside that branch. Set `ancestorImports` to `allow` to permit ordinary ancestor files.
- **placement** proposes a location beside consumers in one directory or in the shared directory of their nearest common ancestor. **unnecessary-sharing** narrows a shared scope when one branch uses the file. A shared directory at the nearest common ancestor of consumers in more than one directory is correct, also when `ancestorImports` is `allow`. Parent composition alone does not force a child file to move.
- **routes** describes file-based route trees, such as TanStack Router. Each pattern in `roots` selects a route folder. If two route folders are nested, the outer folder is the root. The router reads each file in a root as a route, except a file with a path segment that starts with `ignorePrefix`. The default prefix is `-`. Colint makes each route file an entry point. Files under a prefixed path are ordinary modules. Placement never proposes a route path. It puts the file in a prefixed folder beside its consumers. Colint names this folder with the first rule that applies: the first prefixed folder of the file, the nearest current folder of the file, the prefixed folder that a consumer route in the destination directory imports the most, and then the file name. Colint does not use the name of a folder that contains the destination, such as `src`, or the name of a shared directory. For example, `src/billing/card.tsx` goes to `routes/_authed/-billing/card.tsx`. If a new folder gets only one file, the file goes into the prefixed folder of a consumer route that all its consumers can see. A folder that has modules comes before a new folder, and a new folder with a feature name comes before a new folder with a file name. For example, `src/format.ts` goes to `routes/_authed/-billing/format.ts` when `routes/_authed/billing.tsx` imports it. If no such folder is available, the finding and the plan move have a `note` that tells why Colint names a new folder for one file. When `descendantImports` is `deny`, a route file has the visibility of a module in each prefixed folder beside it, because the router reads the route and these folders as one unit. For example, `routes/billing.tsx` can import `routes/-billing/total.ts`, but not `routes/-billing/fields/amount.tsx`. In a route tree, the prefixed form of a shared directory name, such as `-shared`, is also a shared directory. Outside a route tree, `-shared` is an ordinary folder. An override can replace `roots` or `ignorePrefix`. Do not include route files in `entrypoints`, because that also pins the prefixed modules.
- **orphan** reports a production file with no direct production consumer. It also reports a test or development file, such as a helper, that no file uses. This is a review signal for entry points and unused files. A disconnected cycle can have consumers. A file that only an unused file imports has a consumer, so Colint reports it after you remove the unused file. A static `new URL(path, import.meta.url)` or `import.meta.glob` pattern that names a file is a use of the file. Colint does not read a path that code builds in a different way, such as with `path.join`. Pin framework entry points, and files that start from such a path, in `entrypoints`. Exact manifest exports, main files, binaries, declaration files and the files that a manifest script names have fixed locations. A tool finds test and configuration files by their names, so the files that match `toolEntrypoints` are not findings.
- **cycle** and **workspace-cycle** show paths that close a cycle, including type edges. Workspace checks also include manifest dependencies. The report gives witnesses and does not enumerate every possible cycle.
- **re-export** follows explicit named forwards inside a workspace and checks the original consumer. Namespace access, star expansion and arbitrary wrappers have no symbol tracing. Direct imports are still checked.
- **parse** reports syntax errors. **unresolved** reports unknown local targets and computed imports that cannot be reduced to strings. Unknown bare package names are external unless recognized as aliases. Use `external` only for trusted specifiers that need no checks.

The default test patterns include test and spec suffixes and test, tests, **tests** and e2e directories. Tests and development files do not control production placement. When production uses a development file, a place is correct if it is correct for all its consumers or for its production consumers alone. If neither is true, only the production consumers control its placement. Test helpers can use test consumers. The default development paths include scripts directories and configuration files. The `tests` and `development` lists replace their defaults. The default `toolEntrypoints` patterns include test and spec suffixes and configuration files, and a list replaces this default. If your test runner starts each file of a directory such as `__tests__`, add the directory to `toolEntrypoints`. An `entrypoints` match fixes the location of a file, but a `toolEntrypoints` match does not, so a test can move with its subject. Use `generated` to skip analysis of generated sources. A generator chooses the location of a generated file, so an import into it needs no directory visibility. Use `ignore` to remove paths from discovery. Overrides apply in order. Lists of entry points, tool entry points, generated paths, tests and development files accumulate. Rule and alias keys merge.

An override can have a `name`, for example the ticket that deletes it. An override with `targets` applies its `rules` only to the findings whose target matches one of the globs. The target is the imported module or, when the import does not resolve, the specifier. A finding with no target, for example `orphan` or `placement`, uses its file. Two owners can split the findings of one file by target:

```json
{
  "overrides": [
    {
      "name": "#12 move the text modules to shared",
      "files": ["apps/shop/**"],
      "targets": ["apps/shop/src/i18n/**"],
      "rules": { "directory-visibility": "off" }
    }
  ]
}
```

An override with `targets` can change only `rules`.

Set a rule to `"off"` or `"error"` under `rules`. Prefer a narrow exception with a reason. Match the source and resolved target, or the import specifier for direct imports. For a file-only finding, use the file as both paths.

```json
{
  "exceptions": [
    {
      "rule": "directory-visibility",
      "from": "apps/shop/src/pay/card.ts",
      "to": "apps/shop/src/registry.ts",
      "reason": "The framework loads one registry at this path."
    }
  ]
}
```

An exception covers one rule. **unused-exception** fails the check when an exception has no match.

**unused-override** fails the check when an override turns off a rule and that rule has no finding in the files of the override. For an override with `targets`, the finding must also match a target. Colint reports each override and rule pair once. The message gives the position of the override in `overrides`, its name, its file patterns and the rule. The finding has the same data in its `override` field. Its file is the first pattern of the override, so `--path` finds it with the findings of that area. When two or more overrides turn off the same rule for a finding, the last override hides the finding. Thus you can remove all the reported pairs together. An override that turns on a rule is not reported. Use this rule when you adopt Colint in steps: turn on all the rules, add one override for each area that is not clean, and remove the override when you fix the area. Then Colint tells you when an area is clean and its override stays in the policy.

Parse errors, unused exceptions and unused overrides cannot have exceptions.

## Interpret the simulation

The planner keeps import relationships fixed and recalculates ownership after each round. It skips known collisions, fixed destinations, changes of workspace or test scope, and files with certain unresolved graph risks. It stops when no move remains, a state repeats or 64 rounds finish. A stable plan can still have errors. Risks include proposals blocked in earlier rounds. The imports table lists sites to review. The plan does not execute a build, check reflection or prove that a move is safe. Review large shared directories for missing feature boundaries before you move files.

A test moves with its subject. The subject of a test is the module of its name, such as `x.ts` for `x.test.ts` or `x.spec.tsx`. If no module has its name, the subject is the only production module of the same workspace that the test imports or mocks. The policy `tests` list tells which files are tests. A test pairs only when it is in the folder of its subject, or below that folder in a test folder such as `__tests__`. A test in a separate test tree, such as `tests/` at the workspace root, does not pair. A test that another file imports is a helper and does not pair. The test keeps its path relative to the subject, so `lib/__tests__/x.test.ts` goes to `cart/__tests__/x.test.ts` when `lib/x.ts` goes to `cart/x.ts`. The test and its subject are one move group. In `plan.json`, the move of a test has a `subject` field with the original path of its subject. If the test cannot go to its place, the subject stays too, and a risk names the two files.

The planner does not propose a destination where an import resolves to a different file after the move. This applies to the imports of the moved file and to the imports of the files beside the destination. For example, when `src/cart/guide.ts` exists, `src/lib/guide.tsx` does not go to `src/cart/guide.tsx`, because `../lib/guide` becomes `./guide` and reaches `guide.ts` first. When `src/shop/page.ts` imports `./card` and gets `card.tsx`, `src/util/card.ts` does not go to `src/shop/card.ts`. The file stays at its last safe place, and a `Shadowed destination` risk tells which import resolves to a different file.

## Apply the plan

Run `colint plan`, read the plan, and then run `colint plan --apply`. Use the same `--root`, `--config` and `--out` values for the two commands. Apply stops with exit status 2 and changes no file when one of these conditions is true:

- The `generation` of `plan.json` is not the `generation` of `report.json`.
- The files or the policy changed after the plan, so a new plan gives different moves or risks.
- A source file is missing or a destination is occupied.

Apply changes each specifier that a move breaks, in all files of the project. A specifier keeps its form:

- A relative specifier stays relative.
- A `tsconfig` path alias, a configured alias, a package `exports` specifier and a package `imports` specifier (`#name`) keep their prefix.
- The extension rule stays the same: no extension, a `.ts` extension, a `.js` extension for a TypeScript file, or a directory with an `index` file.

Apply changes static imports, re-exports, `import type`, `export type`, `import()` and `require()` with a string literal, `vi.mock` and `jest.mock` paths, and `new URL(path, import.meta.url)` paths. Then Git moves each tracked file with `git mv`, so `git status` shows a rename. Apply moves an untracked file or a file outside Git on the disk. It removes the directories that the moves make empty.

Apply does not make a move in these conditions. It lists each move that it does not make, with the reason, as a `Skip` line:

- A risk of the plan names the file. A risk without a file stops all moves.
- A different move of its group does not occur. A test does not leave its subject, and a subject does not leave its test.
- No specifier of the same form reaches the new path. For example, the `imports` map of the package has no entry for the new directory.
- The new specifier is not a plain string, or it needs escape characters.
- After the move, the resolver finds a different file first. For example, `./guide` reaches `guide.ts` before the moved `guide.tsx`. The planner does not propose such a move, so this condition applies only when the files changed in a way that the plan did not see.
- A glob pattern of `import.meta.glob` matches the file.
- The destination stays occupied because a different move does not occur.

A move that apply does not make can stop other moves, so apply does the check again until no move changes. Apply lists a computed specifier, such as a template literal with an expression, as a `Review` line. Examine these sites yourself. Apply does not change configuration files, scripts, documentation or other strings that contain a path.

After the moves, apply checks the project again and writes `report.json` and `apply.json`. A `Changed target` line shows an import that does not reach the moved file. Then the exit status is 1. Output has a budget of about 4 KB. Use `--all` for all lines, or read `apply.json`. Add `--json` for bounded JSON output.

## Implementation and limits

Oxc parses JS, JSX, TS and TSX, including module variants. The resolver uses TypeScript paths, configured aliases, extension substitution and workspace package exports. The checker reads static imports, exports, type queries, literal dynamic imports, simple string concatenation, `require` and `require.resolve`. It does not execute bundler plugins. A shadowed `require` can produce a finding. Use source exports or map build-only entry points explicitly. Package conditions can differ from a custom runtime.

The CLI scans tracked and nonignored files in a Git root. Outside Git it walks the directory. It skips dependency, cache and common output directories. The parse cache uses file identity, size and timestamps. Use `--fresh` to bypass it. The Node API exports `check(root, config)`, `plan(root, config)` and `Session`. Use `session.update(paths)` for edits to existing source files. Create a new session for inventory, manifest or resolver changes.

Run `npm run bench -- ../my-project ./policy.json` after the build. This measures fresh and cached CLI runs, same-content incremental checks and visitor replay. It also generates a temporary 12,000-file project. Visitor replay excludes the editor, IPC and Oxlint parsing. Measure the actual Oxlint command separately.

## Design references

[Shopify's Packwerk retrospective](https://shopify.engineering/a-packwerk-retrospective) describes declared dependencies and the cost of unresolved exceptions. [Nx](https://nx.dev/docs/features/enforce-module-boundaries) uses project tags for allowed dependencies. [Bazel](https://bazel.build/concepts/visibility) supports visibility by package and subtree. [JS Boundaries](https://www.jsboundaries.dev/docs/overview/) classifies files and relationships. Colint uses its own ownership analysis because the destination depends on all consumers and can change after a move. [Oxlint JavaScript plugins](https://oxc.rs/docs/guide/usage/linter/js-plugins.html) supply the per-import integration.
