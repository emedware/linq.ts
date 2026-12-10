# Tasks

## 1. Analysis gate + positional emission

- [ ] 1.1 Lift the `groupIntoPending` gate for `where` only in `analyzeStructure` (`orderby` after `into` stays rejected), verified by `compileBody` no longer throwing the key-pushdown diagnostic for `group ... into g where g.key > 1 ...`
- [ ] 1.2 Emit key-only `where` as a pre-`groupBy` `.where()` via `rewriteGroupKeyRef` substitution on the pre-group scope, verified by compile-output string tests showing `.where((u) => (u.deptId > 1)).groupBy(...)` order
- [ ] 1.3 Emit aggregate `where` as a post-`groupBy` `.where()` on the grouped-row scope via `rewriteGroupAlias`, verified by compile-output string tests showing `.groupBy(...).where(...)` order with `key` / `entries.*` addressing

## 2. Parity + explicit rejects

- [ ] 2.1 Add mem parity tests for both positions (key-only and aggregate `where` after `group ... into`), verified by compile≡runtime row equality on the mem provider
- [ ] 2.2 Add knex key-only pushdown parity test, verified by identical rows on the knex fixture
- [ ] 2.3 Pin the knex aggregate-position explicit reject (named HAVING-unsupported diagnostic, never silent), verified by the expected throw while `validate-only` passes the same file, plus statement-budget check that no partial statement executed

## 3. Final verification

- [ ] 3.1 Run the full test suite and Biome check (`npx biome check .`), verified by zero errors
- [ ] 3.2 Update `apps/docs-site` (`/lq/plugin` shape list: key-only compiles everywhere, aggregate position mem-only until HAVING), verified by re-running Biome after docs edits
