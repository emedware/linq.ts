# Tasks

## 1. Core HAVING stage

- [x] 1.1 Add the post-group filter stage to the `Queryable` surface with mem/sync lowering (filter grouped rows natively), verified by mem unit tests filtering groups by count with byte-identical rows across executions
- [x] 1.2 Lower the stage to SQL `HAVING` in `toKnexGroupBy` (same statement, reusing aggregate lowering), verified by `toSQL()` snapshot showing `GROUP BY ... HAVING ...` and a statement-budget test pinning 1 statement

## 2. lq runtime + compile targeting

- [x] 2.1 Retarget runtime aggregate `where` after `group ... into` from "need HAVING" fail to the new stage (key-only keeps pushdown), verified by runtime parity tests on mem for `where g.count() > 1` matching the `select`-first workaround rows
- [x] 2.2 Emit aggregate `where` after `group ... into` to the new stage in `emitMethodCalls` (requires proposal A's positional lowering; include it here if A is skipped), verified by compile≡runtime parity on mem and knex for key-only and aggregate positions
- [x] 2.3 Cover IDB/sheets surfaces (client-side filter or named reject per surface), verified by parity-or-reject tests per surface

## 3. Final verification

- [x] 3.1 Run the full test suite and Biome check (`npx biome check .`), verified by zero errors
- [x] 3.2 Update `apps/docs-site` (provider HAVING + LQ continuation pages: aggregate `where` fully supported), verified by re-running Biome after docs edits
