# Tasks

## 1. Core bind state and parser scope

- [x] 1.1 Add `bind` bindings to `ATable`/queryable chain state (clone-through, last-wins merge) with key validation (identifier-shaped, no `__` sentinel) + scalar-only values, verified by unit tests on validation errors (note: shorthand-vs-alias is NOT enforced — same object at runtime; range/`let` collision is enforced by the `lq` compiler at emit time in 3.1, since hand-written chains have no range scope)
- [x] 1.2 Thread a bindings scope through `parsePredicate`/`parseValue`/`parseScalarLambda`/`parseObject`/join/group variants into `toDbValue` (bound name → `DbAtom`), lambda params shadowing bind keys, verified by parser unit tests (`age > k` with `{ k: 5 }` → `DbAtom(5)`; unbound `evil` still throws with the bind hint)
- [x] 1.3 Document "bind first, snapshot frozen, lambda-shadows-bind, shorthand convention, typo fails at parse" in the `bind` JSDoc, verified by typecheck

## 2. Provider lowering

- [x] 2.1 Knex: `where`/`select`/`orderBy`/join keys/group honour the stash as `?` bindings, verified by `toSQL()` showing `WHERE stuff > ?` with `k` bound plus mem≡knex row parity
- [x] 2.2 Mem/sync: operators consult the stash at execution with snapshot semantics (mutate-after-bind test expects the frozen value), verified by mem/sync parity tests
- [x] 2.3 IDB/sheets/write-only: same scope threading or an explicit unsupported diagnostic, verified by provider tests

## 3. lq compiler bind emission

- [x] 3.1 Async emits `.bind({ k })` for bare-identifier placeholders and `const __vN = (expr)` (global counter) + `.bind({ __vN })` otherwise; sync hoists EVERY placeholder to `const __vN = (expr)` with no `.bind` call (the const is the snapshot), verified by compile-output string tests on all shapes + sync parity tests
- [x] 3.2 Delete `allowValuePlaceholders` (`AnalyzeOptions`, plugin option, probes, tests), verified by `rg allowValuePlaceholders` returning nothing and `npx tsc` clean
- [x] 3.3 Shrink `notes/TODO.md` fallback section to the structural four (pair-carry, join-after-into, where-after-group-into, stub divergence), verified by reading the file

## 4. Final verification

- [x] 4.1 Run `npm test` and `npx biome check .` clean, verified by command output
- [x] 4.2 Update `apps/docs-site` for the `bind` operator (bind-first, snapshot trap, shorthand-only, typo hint), verified by reading the changed pages
