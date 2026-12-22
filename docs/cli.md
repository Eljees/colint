# Command line

Run `colint --help` for the full list of options.

## Commands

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

## Project and policy

Without `--root`, Colint checks the working directory. Without `--config`, it loads `colint.config.ts`, then `colint.config.json`, from the project root. If neither exists, Colint uses the defaults. The CLI resolves explicit paths from the working directory. Use a trusted TypeScript configuration. Node executes it.

```sh
colint report --root ../my-project --config ./policy.json --out .colint/my-project
```

## Exit status and reports

Checks return 0 for success, 1 for findings, and 2 for execution errors. The simulation uses the current findings for its exit status. List and explain return 0 on a successful read. Select a report directory with `--out`. Use separate directories to retain multiple runs. Only plan and report update the simulation. Each run writes a new `generation` value in `report.json` and `plan.json`. The plan applies to the report only when the two values are equal. Reports contain project paths and dependency data.

## Output for agents

For agents, start with `check --json`. Output defaults to ten findings and a budget of about 8 KB. Use `--limit 0` to get only the summary and the counts. The exit status does not change. Use `list --workspace apps/shop`, `--path src/cart` or `--rule` to narrow the results. Filters do not change the check status. IDs include the rule, file, target, proposed path and occurrence number. Line changes alone do not change an ID. Use `explain ID --all` for large records. Reserve `--all` for explicit full output.

## Git hooks and CI

Use `colint check --staged` in the pre-commit hook and `colint check --fresh` in CI. Run both at the repository root. Do not pass a list of changed files. A removed import can change ownership in an unchanged file. The staged check requires Git, temporary disk space and installed dependencies. It checks the tree that a commit records, so it excludes intent-to-add files. It includes files outside a sparse checkout. It rejects unresolved merges. Colint does not check source symlinks; it checks the file that a symlink points to. It does not include submodules. A policy outside the repository uses its current disk contents. After a cancelled check, the next staged check removes the old temporary copy.
