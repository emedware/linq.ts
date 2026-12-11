# Proposal

## Why

Inline scalar array membership such as `[1, 2, 3].includes(u.id)` must translate directly to SQL IN without an explicit binding. Users also need bound array/Set membership to filter in one parameterized SQL statement while retaining predictable memory-provider behavior.

## What Changes

- Extend explicit bindings to snapshot validated scalar arrays and Sets in addition to existing scalars.
- Recognize inline scalar-array `.includes(value)` without `.bind()`, as well as bound-array `.includes(value)` and bound-Set `.has(value)` as one boolean membership operation, with composition-time receiver validation.
- Compile membership to parameterized Knex SQL with defined empty-list, null, and negation behavior; evaluate the same IR in IndexedDB and Google Sheets.
- Preserve string and terminal `contains` behavior. Exclude automatic closure capture, row-valued collections, custom `has` methods, and new terminal operators.

## Capabilities

### New Capabilities

None; membership extends the existing expression and binding contracts.

### Modified Capabilities

- `explicit-bind`: permit validated collection snapshots alongside scalar values.
- `expression-language`: add bound collection membership and collection-aware parser scopes.
- `remote-expression-compiler`: lower boolean membership in predicates and projections with bound parameters.

## Impact

Core binding types/snapshot handling, parser scope and expression IR, shared operations, Knex SQL lowering, IDB/Sheets evaluators, lq grammar/editor coverage, provider parity tests, and apps/docs-site guides. No new dependencies are expected. This intentionally relaxes the previous array/Set binding rejection contract without changing scalar bindings.
