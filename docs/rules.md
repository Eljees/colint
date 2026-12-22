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

## `directory-visibility`

This rule permits files in the same directory and any descendant. For example, `orders/index.ts` can compose `orders/pay/card.ts`. That card can use `orders/shared/money.ts` and `orders/pay/fields.ts`. It cannot use `orders/refunds/form.ts`, `orders/index.ts` or `orders/refunds/shared/tax.ts`. A shared branch serves its parent's subtree. The same rules apply inside that branch. Set `ancestorImports` to `allow` to permit ordinary ancestor files.

## `placement`

This rule proposes a location beside consumers in one directory or in the shared directory of their nearest common ancestor.

## `unnecessary-sharing`

This rule narrows a shared scope when one branch uses the file. A shared directory at the nearest common ancestor of consumers in more than one directory is correct, also when `ancestorImports` is `allow`. Parent composition alone does not force a child file to move.

## `orphan`

This rule reports a production file with no direct production consumer. This is a review signal for entry points and unused files. A disconnected cycle can have consumers. Pin framework entry points in `entrypoints`. Exact manifest exports, main files, binaries and declaration files have fixed locations.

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
