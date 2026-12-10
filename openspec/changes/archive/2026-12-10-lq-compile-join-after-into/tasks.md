# Tasks

## 1. Analysis gate + emission

- [x] 1.1 Lift the `selectIntoCount` join gate in `analyzeStructure` for inner joins only (`group ... into` and left-join-after-`into` still reject), verified by `compileBody` no longer throwing the key-rebasing diagnostic for `select u into a join ...`
- [x] 1.2 Emit the derived-table wrap for the join-after-`into` shape (knex: `from(subquery) as __sqN` scope; mem: plain chained `.select().join()`), verified by compile-output string tests for identity `select u into a` showing the wrap on the knex path
- [x] 1.3 Cover computed projections (`select { id: u.deptId + 1 } into a join ... on a.id ...`), verified by compile≡runtime parity tests on mem and knex

## 2. Provider lowering + parity

- [x] 2.1 Lower the wrapped outer in knex (reuse `wrapSelfAsSubquery`-style path; outer keys scope to the derived alias), verified by `toSQL()` snapshot showing `FROM (...) AS __sqN JOIN ...` with a single statement
- [x] 2.2 Add mem≡knex≡runtime parity tests for join-after-`into` (identity + computed projections), verified by the new tests passing on both providers
- [x] 2.3 Pin the still-rejected shapes (`join` after `group ... into`, left-join after `into`, scalar-`into` if unscopable) with explicit WHY-diagnostic tests, verified by `compileSource` throwing the expected messages while `validateSource` passes

## 3. Final verification

- [x] 3.1 Run the full test suite and Biome check (`npx biome check .`), verified by zero errors
- [x] 3.2 Update `apps/docs-site` (`/lq/plugin` uncompilable-shape list) for the narrowed reject, verified by re-running Biome after docs edits
