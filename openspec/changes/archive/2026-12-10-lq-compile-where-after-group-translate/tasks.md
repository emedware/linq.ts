# Tasks

## 1. Analysis gate + positional emission

- [x] 1.1 Lift the `groupIntoPending` gate for `where` only in `analyzeStructure` (`orderby` after `into` stays rejected), verified by `compileBody` no longer throwing the key-pushdown diagnostic for `group ... into g where g.key > 1 ...`
- [x] 1.2 Emit key-only `where` as a pre-`groupBy` `.where()` via `rewriteGroupKeyRef` substitution on the pre-group scope, verified by compile-output string tests showing `.where((u) => (u.deptId > 1)).groupBy(...)` order
- [x] 1.3 Emit aggregate `where` as the `groupBy` HAVING predicate (3rd arg on the grouped-row scope via `rewriteGroupAlias`), verified by `group-having.test.ts` mem/sync/knex parity (delivered by HAVING support in HEAD)

## 2. Parity + explicit rejects

- [x] 2.1 Add mem parity tests for both positions (key-only and aggregate `where` after `group ... into`), verified by compile≡runtime row equality on the mem provider
- [x] 2.2 Add knex key-only pushdown parity test, verified by identical rows on the knex fixture
- [x] 2.3 Pin the knex aggregate-position HAVING parity (single-statement `GROUP BY ... HAVING`, never silent), verified by `group-having.test.ts` knex rows + `diagnostics.test.ts` 1-statement budget — supersedes the original explicit-reject wording since HAVING support landed

## 3. Final verification

- [x] 3.1 Run the full test suite and Biome check (`npx biome check .`), verified by zero errors
- [x] 3.2 Update `apps/docs-site` (`/lq/plugin` shape list: key-only compiles everywhere, aggregate position mem-only until HAVING), verified by re-running Biome after docs edits
