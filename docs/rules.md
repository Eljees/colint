# Rules

All rules are on by default. All findings are errors. Set a rule to `"off"` in the [policy](configuration.md) to disable it.

## `application-isolation`

This rule blocks all other workspaces from importing an application, including libraries, scripts and tests. A public export does not override this rule.

## `layer`

This rule checks the allowed destination roles in `boundaries` for cross-workspace imports. It also checks `layerImports` between distinct file layers. Unclassified endpoints and omitted source policies have no allowlist constraint.

## `public-api`

This rule requires a package export across workspaces. A relative path or an alias into another workspace fails this check. A self-reference still has to pass local visibility.

## `broad-export`

This rule reports the unrestricted `./*` key.

## `dependency`

This rule requires a declaration of each imported workspace. Production can use dependencies, peer dependencies or optional dependencies. Tests and development files can also use development dependencies.

## `development-import`

This rule reports a production file that imports a test or development file. The finding gives the two files and the line. An import from a test or development file is not a finding. A dynamic import is a finding, because production loads the file at run time. A type-only import is a finding, because it makes a production type depend on test code. The rule also checks a file that a static `new URL(path, import.meta.url)` or an `import.meta.glob` pattern names. A negated pattern in the same `import.meta.glob` call, such as `!./pages/*.test.ts`, removes its files.

Move the code that production needs to a production module. For an intended seam, such as a demo mode that runs a fake store, use an exception with a reason. The exception hides one edge, and `unused-exception` reports it when the import goes.

## `directory-visibility`

This rule permits files in the same directory and any descendant. For example, `orders/index.ts` can compose `orders/pay/card.ts`. That card can use `orders/shared/money.ts` and `orders/pay/fields.ts`. It cannot use `orders/refunds/form.ts`, `orders/index.ts` or `orders/refunds/shared/tax.ts`. A shared branch serves its parent's subtree. The same rules apply inside that branch. Set `ancestorImports` to `allow` to permit ordinary ancestor files.

## `placement`

This rule proposes a location beside consumers in one directory or in the shared directory of their nearest common ancestor.

## `unnecessary-sharing`

This rule narrows a shared scope when one branch uses the file. A shared directory at the nearest common ancestor of consumers in more than one directory is correct, also when `ancestorImports` is `allow`. Parent composition alone does not force a child file to move.

## `orphan`

This rule reports a production file with no direct production consumer. It also reports a test or development file, such as a helper, that no file uses. This is a review signal for entry points and unused files. A disconnected cycle can have consumers. A file that only an unused file imports has a consumer, so Colint reports it after you remove the unused file.

A static `new URL(path, import.meta.url)` or `import.meta.glob` pattern that names a file is a use of the file. Colint does not read a path that code builds in a different way, such as with `path.join`. Pin framework entry points, and files that start from such a path, in `entrypoints`.

Exact manifest exports, main files, binaries, declaration files and the files that a manifest script names have fixed locations. A tool finds test and configuration files by their names, so the files that match `toolEntrypoints` are not findings.

## `cycle` and `workspace-cycle`

These rules show paths that close a cycle, including type edges. Workspace checks also include manifest dependencies. The report gives witnesses and does not enumerate every possible cycle.

## `re-export`

This rule follows explicit named forwards inside a workspace and checks the original consumer. Namespace access, star expansion and arbitrary wrappers have no symbol tracing. Direct imports are still checked.

## `parse`

This rule reports syntax errors.

## `unresolved`

This rule reports unknown local targets and computed imports that cannot be reduced to strings. Unknown bare package names are external unless recognized as aliases. Use `external` only for trusted specifiers that need no checks.

## `unused-exception`

This rule fails the check when an exception has no match.

## `unused-override`

This rule fails the check when an override turns off a rule and that rule has no finding in the files of the override. For an override with `targets`, the finding must also match a target. Colint reports each override and rule pair once. The message gives the position of the override in `overrides`, its name, its file patterns and the rule. The finding has the same data in its `override` field. Its file is the first pattern of the override, so `--path` finds it with the findings of that area. When two or more overrides turn off the same rule for a finding, the last override hides the finding. Thus you can remove all the reported pairs together. An override that turns on a rule is not reported. Use this rule when you adopt Colint in steps: turn on all the rules, add one override for each area that is not clean, and remove the override when you fix the area. Then Colint tells you when an area is clean and its override stays in the policy.
