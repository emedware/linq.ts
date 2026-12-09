# Tasks

## 1. Core bind state and parser scope

- [ ] 1.1 Add `bind` bindings to `ATable`/queryable chain state (clone-through, last-wins merge) with key validation (identifier-shaped, no `__` sentinel, no range/`let` collision) + scalar-only values, verified by unit tests on validation errors (note: shorthand-vs-alias is NOT enforced — same object at runtime)
- [ ] 1.2 Thread a bindings scope through `parsePredicate`/`parseValue`/`parseScalarLambda`/`parseObject`/join/group variants into `toDbValue` (bound name → `DbAtom`), lambda params shadowing bind keys, verified by parser unit tests (`age > k` with `{ k: 5 }` → `DbAtom(5)`; unbound `evil` still throws with the bind hint)
- [ ] 1.3 Document "bind first, snapshot frozen, lambda-shadows-bind, shorthand convention, typo fails at parse" in the `bind` JSDoc, verified by typecheck

## 2. Provider lowering

- [ ] 2.1 Knex: `where`/`select`/`orderBy`/join keys/group honour the stash as `?` bindings, verified by `toSQL()` showing `WHERE stuff > ?` with `k` bound plus mem≡knex row parity
- [ ] 2.2 Mem/sync: operators consult the stash at execution with snapshot semantics (mutate-after-bind test expects the frozen value), verified by mem/sync parity tests
- [ ] 2.3 IDB/sheets/write-only: same scope threading or an explicit unsupported diagnostic, verified by provider tests

## 3. lq compiler bind emission

- [ ] 3.1 Emit `.bind({ k })` for bare-identifier placeholders and `const __vN = (expr)` (global counter) + `.bind({ __vN })` otherwise, verified by compile-output string tests on both shapes
- [ ] 3.2 Delete `allowValuePlaceholders` (`AnalyzeOptions`, plugin option, probes, tests), verified by `rg allowValuePlaceholders` returning nothing and `npx tsc` clean
- [ ] 3.3 Shrink `notes/TODO.md` fallback section to the structural four (pair-carry, join-after-into, where-after-group-into, stub divergence), verified by reading the file

## 4. Final verification

- [ ] 4.1 Run `npm test` and `npx biome check .` clean, verified by command output
- [ ] 4.2 Update `apps/docs-site` for the `bind` operator (bind-first, snapshot trap, shorthand-only, typo hint), verified by reading the changed pages
