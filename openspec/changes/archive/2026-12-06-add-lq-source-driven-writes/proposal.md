# Proposal

## Why

The `lq` write DSL covers single-target `update`/`delete` (filter-in-place via `where`)
plus source-driven `insert` (`insert in ${target} from s in ${source} ...`). What is
missing — and what makes an `lq`-write interesting — is moving data from one table to
another for the other operations: an `update` whose matched rows AND patch values come
from a selection over another table, a `delete` whose doomed rows are selected from
another table. With direct values, `lq` is pointless (method syntax is better); the DSL
earns its keep exactly when the write is specified from data found in another table.
Verified by probe: `update u in ${t} from s in ${src} ...` is rejected today
(`from is not supported in a write template`); only `insert` has a source-driven head.
The CUD engine already has the lowering target (`mergeFrom`: source query + match +
`whenMatched`/`whenNotMatched`, supported by mem/idb/knex).

## What Changes

- Add source-driven `update` and `delete` heads: `update u in ${target} from s in
  ${source} on <target-key> equals <source-key> [where ...] select { patch }` and
  `delete u in ${target} from s in ${source} on <target-key> equals <source-key>
  [where ...]`. Single-target `update`/`delete` keep their exact current semantics.
- Lower source-driven `update` to `mergeFrom` with `whenMatched` computing the patch
  (both range vars in scope, `where` filtering the pair); source-driven `delete` lowers
  to the new `deleteFrom` command (see `add-delete-from-cud`) removing exactly the
  join-hit targets in one command; no `whenNotMatched` in either form.
- Same single-evaluation, fail-before-mutate guarantees as source-driven insert:
  readability + binding preflight before evaluation, one source read per execution,
  projection/match failure leaves the target untouched.
- `writeOptions` (`expected`, `allowFullTable`, `extra`) and result modes
  (`count`/`toArray` post-/pre-images, returning preflight) apply unchanged;
  predicate-free source-driven `update`/`delete` still require `allowFullTable`.
- Extend runtime + build-plugin validation/emission, grammar artifacts, editor/LS
  scope + join-key diagnostics, and document the table-to-table story on
  `/lq/writes` (the actual ask: `update` from data found in another table, by example).

## Capabilities

### New Capabilities

- `lq-source-driven-writes`: join-matched source-driven `update`/`delete` grammar,
  lowering, and guarantees.

### Modified Capabilities

- `lq-cud`: operation-first grammar requirement gains source-driven `update`/`delete`
  heads; source-driven evaluation requirement generalizes beyond insert.
- `lq-build-plugin`: compile emission covers the new write shapes with the same
  single-evaluation constructor parity.
- `lq-grammars`: write-clause lexical coverage for the `from`/`on`/`equals`
  continuation on `update`/`delete` heads.
- `lq-language-server`: target/source variable scope and join-key diagnostics for the
  new heads.

## Impact

- `packages/lq/src/parser.ts` (head merge + key split for `update`/`delete`),
  `desugar.ts` (analysis, validation, `mergeFrom` lowering, single-evaluation
  constructor), `plugin.ts` (validation + emission), grammar artifacts, editor/LS
  scope handling, docs-site `/lq/writes`.
- No CUD contract changes in this change itself: update lowers through the existing
  `mergeFrom` command and target binding; delete lowers through the additive
  `deleteFrom` command landed in `add-delete-from-cud`. Providers without
  `mergeFrom`/`deleteFrom` support reject explicitly as today.
