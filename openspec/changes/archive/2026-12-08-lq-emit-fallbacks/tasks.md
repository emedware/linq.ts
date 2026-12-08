# Tasks

## 1. Value placeholders

- [x] 1.1 Mask `\0N\0` → `0` for `parseable()`/`checkIdents` probes in `analyzeStructureInner` (mirror `checkWriteSelectObject`); keep verbatim splice at emit.
- [x] 1.2 Gate widening to mem/sync roots; knex keeps strict gate until free-var binding proven.
- [x] 1.3 Parity tests: `where u.age > ${min}`, `select { n: ${k} }` (receiver + plain object) runtime vs compiled on mem.

## 2. Chains and ordering

- [x] 2.1 Emit third-`from` member chains / post-`select` continuations as chained `selectMany`/`where`; keep invalid continuations as build errors.
- [x] 2.2 `let` alpha-rename on range-var collision + whole-body fixpoint expansion; unparseable rhs stays build error.
- [x] 2.3 Double `orderby` keeps last key list (replace semantics) in `emitMethodCalls`.
- [x] 2.4 Parity tests for each new shape (reads; writes keep error behavior).

## 3. Verification

- [x] 3.1 `npm test` (496 baseline) + `npx biome check .` clean.
- [x] 3.2 `fixtures/lq-sync` refresh still parser-free (bundle markers absent).
- [x] 3.3 `openspec validate --change lq-emit-fallbacks --strict`.
