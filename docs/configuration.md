# Configuration

Colint reads its policy from `colint.config.ts` or `colint.config.json` in the project root. All fields are optional.

Use the [JSON schema](../schema.json) or import `defineConfig` from `@dannyfranca/colint` in a TypeScript file. This example uses project-specific names.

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

## Tests, development files and generated files

The default test patterns include the `.test` and `.spec` suffixes and the `test`, `tests`, `__tests__` and `e2e` directories. Tests and development files do not control production placement. When production uses a development file, a place is correct if it is correct for all its consumers or for its production consumers alone. If neither is true, only the production consumers control its placement. Test helpers can use test consumers. The default development paths include scripts directories and configuration files. The `tests` and `development` lists replace their defaults.

The default `toolEntrypoints` patterns include test and spec suffixes and configuration files, and a list replaces this default. If your test runner starts each file of a directory such as `__tests__`, add the directory to `toolEntrypoints`. An `entrypoints` match fixes the location of a file, but a `toolEntrypoints` match does not, so a test can move with its subject.

Use `generated` to skip analysis of generated sources. A generator chooses the location of a generated file, so an import into it needs no directory visibility. Use `ignore` to remove paths from discovery.

Overrides apply in order. Lists of entry points, tool entry points, generated paths, tests and development files accumulate. Rule and alias keys merge.

## File-based routes

The `routes` field describes file-based route trees, such as TanStack Router. Each pattern in `roots` selects a route folder. If two route folders are nested, the outer folder is the root. The router reads each file in a root as a route, except a file with a path segment that starts with `ignorePrefix`. The default prefix is `-`.

Colint makes each route file an entry point. Files under a prefixed path are ordinary modules. Placement never proposes a route path. It puts the file in a prefixed folder beside its consumers.

Colint names this folder with the first rule that applies: the first prefixed folder of the file, the nearest current folder of the file, the prefixed folder that a consumer route in the destination directory imports the most, and then the file name. Colint does not use the name of a folder that contains the destination, such as `src`, or the name of a shared directory. For example, `src/billing/card.tsx` goes to `routes/_authed/-billing/card.tsx`.

If a new folder gets only one file, the file goes into the prefixed folder of a consumer route that all its consumers can see. A folder that has modules comes before a new folder, and a new folder with a feature name comes before a new folder with a file name. For example, `src/format.ts` goes to `routes/_authed/-billing/format.ts` when `routes/_authed/billing.tsx` imports it. If no such folder is available, the finding and the plan move have a `note` that tells why Colint names a new folder for one file.

When `descendantImports` is `deny`, a route file has the visibility of a module in each prefixed folder beside it, because the router reads the route and these folders as one unit. For example, `routes/billing.tsx` can import `routes/-billing/total.ts`, but not `routes/-billing/fields/amount.tsx`.

In a route tree, the prefixed form of a shared directory name, such as `-shared`, is also a shared directory. Outside a route tree, `-shared` is an ordinary folder. An override can replace `roots` or `ignorePrefix`. Do not include route files in `entrypoints`, because that also pins the prefixed modules.

## Overrides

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

## Exceptions

Set a rule to `"off"` or `"error"` under `rules` to change it for the full project. Prefer a narrow exception with a reason. Match the source and resolved target, or the import specifier for direct imports. For a file-only finding, use the file as both paths.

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

An exception covers one rule. Parse errors, unused exceptions and unused overrides cannot have exceptions.
