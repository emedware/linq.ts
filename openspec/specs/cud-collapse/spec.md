# cud-collapse Specification

## Purpose

Integrated direct-CUD stores and tables that expose write verbs and scoped transactions natively, with stable provider/store/table terminology and lean core entrypoints, without Proxy views, binding tokens, or dynamic members.

## Requirements

### Requirement: Native write verbs on tables

Every table root SHALL expose `insert/insertGet/update/updateGet/delete/deleteGet/deleteFrom/deleteFromGet/upsert/upsertGet/mergeFrom/mergeFromGet` directly, delegating to its owning store's `execute`/`executeReturning` with itself as target. No read-only root type SHALL remain; misuse of verbs on non-writable entries SHALL throw at run time. No `directCrud()` composition step SHALL be required. Memory writes SHALL require their feature plugin or `mem`; provider-native writes SHALL not.

#### Scenario: Verbs without composition
- **WHEN** calling `mem.from(rows).update({ id: 1 }, { age: 2 })` with `mem-update` or the full `mem` plugin enabled
- **THEN** the update executes against `mem` with the same root identity and no wrapper is constructed.

#### Scenario: Run-time verb misuse
- **WHEN** a verb is invoked on an entry that cannot be written
- **THEN** it throws at run time with an explicit error.

### Requirement: Store base with generic execution

Stores SHALL extend `AStore`, exposing `execute`, `executeReturning`, and `transaction(targets, callback)`; tables SHALL extend `ATable`. `doExecute` SHALL NOT use polymorphic per-result overloads: a single generic execution path SHALL serve both count and returning modes. `AStore` SHALL declare `abstract beginTransaction()` for providers to implement (their connection/staging mechanics) and SHALL implement `transaction(targets, callback)` itself (validation, binding, settlement) on top of it.

#### Scenario: One execution path
- **WHEN** running `execute` and `executeReturning` for the same command shape
- **THEN** both flow through the same generic store path with only result shaping differing.

#### Scenario: Provider implements beginTransaction only
- **WHEN** a provider extends `AStore`
- **THEN** it supplies `beginTransaction` plus its dialect `doExecute` and query roots, and inherits `transaction(targets, callback)` with no override.

### Requirement: Terminology provider store table

The system SHALL use `provider` for the engine module (knex/idb/sheets/mem), `store` for a connection/singleton executor, and `table` for a root exposing its `Queryable` plus verbs. Docs and public names SHALL follow this terminology.

#### Scenario: Doc consistency
- **WHEN** reading provider docs after the collapse
- **THEN** `provider`, `store`, and `table` refer to exactly those concepts.

### Requirement: No Proxy binding or dynamic members

Tables and transactions SHALL be concrete classes without `Proxy` views, `overProto` mixins, `WRITE_TARGET_BINDING` tokens, or dynamic member injection. The explicit exception SHALL be memory feature registration behind concrete declared methods: optional plugin implementations may be installed in shared dispatch slots without injecting members or replacing root identities. All other exceptions SHALL be documented and justified individually.

#### Scenario: Concrete roots
- **WHEN** inspecting a table root or bound transaction root
- **THEN** its verbs are own/prototype class members and no Proxy or binding symbol is involved.

### Requirement: Core entrypoints

`./` SHALL export the memory-store-instance as `mem` and `from` as sugar over it. `./sync` SHALL expose a sync-only `from` over a mem `QueryableSync`. `./provide` SHALL retain its provider-extension role. Neither normal query API entry SHALL implicitly enable optional memory features. The `./mem` subpath SHALL be a side-effect-only full-memory plugin with no public value exports, distinct from the `mem` store value exported by `./`.

#### Scenario: Sugar from
- **WHEN** calling free `from(rows)` from `./`
- **THEN** it behaves as `mem.from(rows)`, subject to the same explicitly enabled memory features.

### Requirement: Transaction on the store

`transaction(targets, callback)` SHALL live on the store itself, validating named tables, binding each to one scoped transaction, committing on success and rolling back on failure with existing settlement semantics. Only store-created tables SHALL be valid targets: a transaction-bound root (even though it extends `ATable`) SHALL reject as a target at run time — transactions do not nest. Capability probing via composed-view types SHALL NOT exist.

#### Scenario: Store transaction
- **WHEN** calling `mem.transaction({ users }, async ({ users }) => { await users.insert(r) })`
- **THEN** both reads and writes share one transaction that commits on success and rolls back on throw.

#### Scenario: Bound root is not a target
- **WHEN** a transaction-bound root is passed as a `transaction()` target (same or another store)
- **THEN** the call rejects at run time without invoking the callback.
