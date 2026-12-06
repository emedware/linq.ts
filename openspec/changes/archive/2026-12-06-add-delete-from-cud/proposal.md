# Proposal

## Why

The `mergeFrom` command can only patch (`whenMatched`) or insert
(`whenNotMatched`) — it has no delete arm. Source-driven `delete`
(`delete u in ${t} from s in ${src} on ...`, from `add-lq-source-driven-writes`)
therefore has no one-shot lowering target: the fallback is read-then-delete in
two steps with a race window, and no dialect-portable SQL shape. Every provider
already executes plain `delete`; what is missing is the source-driven variant.

## What Changes

- Add a `deleteFrom` write command: `{ kind: 'deleteFrom', source, match }`
  plus `expected`/`allowFullTable` forwarding, alongside the existing five
  command kinds. No `mergeFrom` semantics change.
- Add its `direct-crud` pendant: `deleteFrom(source, match, options?)` and
  `deleteFromGet(source, match, options?)` on `DirectWrites`, same delegation
  shape as `mergeFrom`/`mergeFromGet`.
- Execute it in all three providers: memory (materialize once, plan hit-set,
  atomic delete), Knex (one statement — `DELETE WHERE EXISTS (source
  subquery)` — on every dialect including sqlite, no MERGE needed),
  IndexedDB (single store transaction, read + cursor-delete).
- Result semantics mirror `delete`: `count` reports removed rows, `toArray`
  reports pre-images where returning is available, rejecting before mutation
  otherwise. Match cardinality: duplicates either way are safe (delete is
  idempotent) — no 1:1 enforcement like merge.

## Capabilities

### New Capabilities

- `cud-delete-from`: source-driven `deleteFrom` command contract, direct
  pendant, and provider execution guarantees.

### Modified Capabilities

- None (additive: existing five command kinds and `mergeFrom` keep exact
  semantics).

## Impact

- `packages/core/src/cud.ts` (command union + `assertWriteAllowed`),
  `packages/core/src/direct-crud.ts` (`MergeActions`-style actions type,
  `DirectWrites.deleteFrom/deleteFromGet`, mixin delegation),
  `packages/core/src/mem.ts` (+ transaction staging),
  `packages/knex/src/index.ts` (one-statement `DELETE WHERE EXISTS`),
  `packages/idb/src/cud.ts` (single-store tx), provider specs + docs.
- Unblocks the honest one-shot lowering of source-driven `delete` in
  `add-lq-source-driven-writes` (update keeps `mergeFrom`, delete takes
  `deleteFrom`).
