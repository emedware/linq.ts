# Spec Delta

## MODIFIED Requirements

### Requirement: Deferred read-only collection roots

The provider SHALL expose asynchronous read-only roots for named collections using a caller-supplied database handle. Composition and inspection SHALL perform no I/O. Each terminal SHALL create a fresh read execution. The provider SHALL NOT close the caller client or expose writes, transaction controls, or mutating pipeline stages. The provider SHALL additionally expose opt-in writable roots (see Writable collection roots) without changing `from()` read-only semantics.

#### Scenario: Repeat query
- **WHEN** a collection query is composed and materialized twice
- **THEN** composition sends no commands and the two terminals each perform a fresh read.

### Requirement: Explicit capability limits

Set operations, distinct, By-key operations, groupJoin, nested collection flat-map, defaultIfEmpty, arbitrary folds, and range/repeat generation SHALL reject explicitly in this initial provider. empty SHALL return no rows without commands. No unsupported operator SHALL silently fetch documents for local evaluation. Write commands whose Mongo mapping is ambiguous (see Writable collection roots) SHALL likewise reject explicitly before mutation.

#### Scenario: Unsupported set operation
- **WHEN** a query requests union or distinct
- **THEN** it rejects before database commands and explains explicit materialization as the local alternative.

## ADDED Requirements

### Requirement: Writable collection roots

The provider SHALL expose opt-in writable roots for named collections whose write verbs and lq writes execute normalized CUD (`insert`/`update`/`delete`/`upsert`, and `deleteFrom`/`mergeFrom` where mapping is well-defined) with the same count/row outcomes as other providers for equivalent commands. Derived/read-only roots SHALL remain verb-free. Writable roots SHALL require declared stable keys; writes targeting collections without declared keys SHALL reject explicitly before any command.

#### Scenario: Insert then query round-trip
- **WHEN** rows are inserted via a writable root and the collection is then read via `from()`
- **THEN** the queried documents equal the inserted documents under declared codecs/key mapping

#### Scenario: Keyed update and delete
- **WHEN** update/delete commands match by declared key fields
- **THEN** exactly the matched documents change, affected counts match matched/modified semantics of other providers, and unmatched commands report zero without side effects

#### Scenario: DeleteFrom and mergeFrom boundaries
- **WHEN** `deleteFrom` predicate or `mergeFrom` source semantics cannot be mapped without ambiguous document matching
- **THEN** the command rejects explicitly before mutation with the unsupported shape named

#### Scenario: Whole-table guard parity
- **WHEN** an unguarded whole-collection update/delete is attempted
- **THEN** shared write-allowed guards reject it exactly as on other providers unless explicit opt-in options are supplied

### Requirement: Writable execution and returning results

Writable execution SHALL map commands to driver CRUD/bulk operations preserving BSON values through declared codecs, SHALL return affected counts and (where requested) affected row snapshots consistent with other providers, and SHALL reject unencodable values or unsafe numeric conversions explicitly before partial mutation where atomicity is promised.

#### Scenario: Returning rows
- **WHEN** a write executes with returning rows
- **THEN** returned snapshots reflect post-write committed documents (insert) or pre-write matched documents (update/delete) per shared returning semantics

#### Scenario: Bulk atomicity scope is explicit
- **WHEN** a multi-document write runs without a transaction session
- **THEN** partial progress on mid-batch driver errors is reported as an execution error naming affected progress, never silently as success

#### Scenario: Unencodable value rejects
- **WHEN** a write contains a value with no declared codec/serialization
- **THEN** execution rejects with table/field context before issuing the offending command

### Requirement: Session transactions by topology

Transactions SHALL require a caller-owned client session over a topology supporting multi-document transactions (replica set/sharded). `beginTransaction`/`beginScopedTransaction` on unsupported topologies SHALL reject explicitly at begin. Single-document writes without a session SHALL remain available on any topology. Transactional writes SHALL commit/abort atomically across collections in the same database, and reads inside the transaction SHALL observe its own writes.

#### Scenario: Transaction commits across collections
- **WHEN** a scoped transaction writes two collections and commits
- **THEN** both collections reflect the writes atomically, visible to subsequent reads

#### Scenario: Transaction rollback
- **WHEN** a transaction callback fails or rollback is invoked
- **THEN** all transactional writes are discarded and no companion/observable state advances

#### Scenario: Standalone rejects transactions only
- **WHEN** `beginTransaction` is called against a standalone deployment
- **THEN** it rejects explicitly naming the topology requirement, while non-transactional single-document writes still succeed

### Requirement: Ownership and read compatibility

Writable execution SHALL NOT close the caller client, SHALL NOT mutate caller-owned document objects passed to writes, and SHALL leave all existing read paths (pipelines, codecs, missing-field semantics, cursor lifecycle) unchanged. Writable roots SHALL share the provider owner/context so cross-context write targets reject explicitly.

#### Scenario: Caller documents not mutated
- **WHEN** documents are passed to insert/upsert
- **THEN** the caller's objects are unchanged after execution (including generated `_id` assignment remaining server-side only)

#### Scenario: Cross-context target rejected
- **WHEN** a write target from another provider/context is executed against Mongo writable roots
- **THEN** execution rejects before any command with an ownership error

### Requirement: Independent provider entry points

This adapter SHALL conform to the shared provider-entrypoints capability for independent direct-access, synchronization-client, and server import graphs. Concrete public entries SHALL follow its design import-boundary mapping and pass packed runtime, declaration, and browser dependency checks.

#### Scenario: Isolated adapter consumption
- **WHEN** a consumer imports only the supported client, direct-provider, or server entry
- **THEN** its dependency graph contains only that role and permitted shared leaves, as defined by [provider-entrypoints](../../../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md).
