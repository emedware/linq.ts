# Design

## Context

See proposal.md for motivation. Today `WriteCommand` (`packages/core/src/cud.ts`)
has five kinds: `insert`, `update`, `delete`, `upsert`, `mergeFrom`. Only
`mergeFrom` takes a query source, and its `MergeActions` are strictly
patch-or-insert (`whenMatched` patches, `whenNotMatched` inserts) — there is
no arm that deletes a matched target. `direct-crud.ts` exposes the same five
kinds through `DirectWrites` (`mergeFrom`/`mergeFromGet` delegate to
`execute`/`executeReturning` with the root as target). Providers: mem
materializes the merge source once and plans atomically (`planMerge` with
1:1 cardinality); knex runs database-side SQL MERGE on **Postgres 15+ only**
(`runKnexMergeFrom` rejects every other dialect before touching the DB);
idb rejects `mergeFrom` outright (multi-store scope it cannot coordinate).
`assertWriteAllowed` gates whole-table `update`/`delete` on `allowFullTable`;
`executeReturning` pre-image/post-image semantics and the
`supportsWriteReturning` preflight already exist per command.

## Goals / Non-Goals

**Goals:** land `deleteFrom` as a sixth command kind with its direct pendant
and all three providers, giving source-driven deletes a one-shot lowering
that works on every dialect including sqlite, with `delete`-mirroring result
semantics and idempotent (not 1:1) duplicate handling.

**Non-Goals:** no `mergeFrom` semantics change (both merge variants keep
exact behavior); no upsert/delete hybrid; no new result modes; no versioned
or EFL interaction change.

## Decisions

### Command shape mirrors delete, match mirrors merge

```ts
{ kind: 'deleteFrom';
  source: QuerySource<Source>;
  match: (target: Target, source: Source) => boolean;
  expected?: 'one'; allowFullTable?: boolean }
```

Why this shape: `source` + `match` reuse the exact `mergeFrom` field types
(one contract for source-driven matching, one expression compiler to learn),
while `expected`/`allowFullTable` reuse the `delete` guards via the existing
`assertWriteAllowed` path (extend it to `deleteFrom`: function matches skip
the empty-object check, object-form matches need opt-in). Alternatives
considered: a boolean `whenMatchedDelete` arm on `mergeFrom` — rejected
because it drags delete through the pg-only MERGE executor and inherits the
1:1 cardinality that is wrong for deletes (deleting the same row twice is
harmless; `planMerge` would reject it).

### Idempotent duplicates, not merge cardinality

`planMerge`-style 1:1 rejection (source row matching two targets, or two
source rows matching one target) does NOT apply. Deletion is idempotent:
each affected target is deleted once regardless of how many source rows hit
it. `expected: 'one'` still applies to the *removed* count, exactly like
`delete`. This is the one deliberate semantic difference from merge, and the
spec pins it so providers cannot diverge.

### Direct pendant follows the merge delegation shape

Add `deleteFrom(source, match, options?)` / `deleteFromGet(source, match,
options?)` to `DirectWrites`, delegating to `execute`/`executeReturning`
with `{ kind: 'deleteFrom', ...options, source, match }` — byte-identical to
how `mergeFrom`/`mergeFromGet` delegate. Options are the `delete` pick
(`expected`, `allowFullTable`); no actions object (nothing to configure
beyond the match). Transaction-scoped bound roots get the pendant for free
through the same binding path.

### Per-provider execution: one statement/tx each, no MERGE anywhere

- **mem** (`packages/core/src/mem.ts`): reuse `materializeMergeSource`
  (readability gate + one materialization + owner check, including foreign
  sources) to snapshot the source, compute the hit-set with the same
  match-on-clones discipline as `planMerge`, then delete in place. Set and
  array runners both covered; transaction staging reuses the same path so
  commit/rollback behave like `delete`. Match/plan failures leave the target
  untouched (plan fully before mutating).
- **knex** (`packages/knex/src/index.ts`): one statement on **every**
  dialect: `DELETE FROM <t> WHERE EXISTS (SELECT 1 FROM (<sourceSql>) AS
  __s WHERE <keyEq> AND <pairWhere>)`. The source subquery is the compiled
  Knex plan (same owner/compatibility checks as merge: incompatible owners
  and untranslatable expressions reject before mutation). Key-equality
  extraction reuses the `extractMergeKeys` conjunct machinery; the pair
  `where` (lq folds `on`-keys AND `where` fragments into the lq-side match)
  compiles through the existing predicate compiler. Returning: mirror
  `runKnexDeleteFull` — pg uses `DELETE ... RETURNING *` for pre-images,
  sqlite pre-reads in the same transaction, unsupported dialects reject
  `executeReturning` before mutation via `supportsWriteReturning`.
- **idb** (`packages/idb/src/cud.ts`): single store transaction — read all,
  compute hit-set with `toArrayPredicate`-style matching, cursor-delete hits
  in the same `readwrite` tx. The cross-store `mergeFrom` rejection stays
  (this command is single-target by construction, so it never hits that
  wall). Pre-images for `rows` mode come from the pre-delete read.

### Result and guard semantics

`execute` returns removed count; `executeReturning` returns independent
pre-image snapshots (clone discipline identical to `delete`). Whole-table
`deleteFrom` (match-all with no defined constraint) requires
`allowFullTable` through the extended `assertWriteAllowed`. Owner checks
(target and source) run before any read or mutation, same order as merge.

## Risks / Trade-offs

- [Risk] Three executors must agree on duplicate and atomicity semantics → Mitigation: spec pins idempotent duplicates + plan-before-mutate; cross-provider parity tests with duplicate-heavy fixtures.
- [Risk] Knex `DELETE WHERE EXISTS` with a compiled subquery may hit dialect quirks (sqlite placeholder limits, pg aliasing) → Mitigation: reuse the merge-tested source-plan compilation; dialect-specific regression tests on sqlite + pg.
- [Risk] lq folds arbitrary pair `where` into the match; untranslatable pairs reject only at execution → Mitigation: same contract as `mergeFrom` (compile-then-reject-before-mutation); lq surfaces the provider error verbatim.
- [Risk] `expected: 'one'` on a join with fan-out surprises callers → Mitigation: document that it counts removed rows; fan-out + `expected: 'one'` rejects before mutation like `delete`.

## Migration Plan

Additive sixth command kind; existing five kinds and `mergeFrom` untouched.
Land contract (`cud.ts` + `direct-crud.ts`) first, then mem → knex → idb, then
docs-site direct-engine page + provider READMEs. Rollback: revert; no stored
state. `add-lq-source-driven-writes` tasks §0 tracks this change as its
prerequisite.
