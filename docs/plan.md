# Plan and apply

`colint plan` simulates the moves that the placement findings propose. `colint plan --apply` makes them.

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

Apply changes static imports, re-exports, `import type`, `export type`, `import()`, `require()`, `require.resolve()` and `import.meta.resolve()` with a string literal, `vi.mock` and `jest.mock` paths, and `new URL(path, import.meta.url)` paths. Then Git moves each tracked file with `git mv`, so `git status` shows a rename. Apply moves an untracked file or a file outside Git on the disk. It removes the directories that the moves make empty.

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
