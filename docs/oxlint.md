# Oxlint plugin

The plugin gives feedback on each import, in the editor and in the Oxlint run. It uses the same policy as the CLI.

Merge these fields into the root Oxlint configuration after you install the package.

```json
{
  "jsPlugins": [
    { "name": "colint", "specifier": "@dannyfranca/colint/oxlint" }
  ],
  "rules": { "colint/boundaries": "error" }
}
```

Run Oxlint from the project root. If the plugin cannot load the policy, it reports one `[policy]` error and skips the checks. To select a file, use `["error", {"config":"policy.json"}]`. The plugin resolves its optional `root` from the Oxlint working directory and `config` from that root. It checks application isolation, layers, public APIs, declared dependencies, production imports of test and development files, directory visibility and unresolved imports. It caches project metadata for up to five seconds per process. Use the CLI to enforce every rule. An Oxlint suppression cannot suppress a CLI finding.
