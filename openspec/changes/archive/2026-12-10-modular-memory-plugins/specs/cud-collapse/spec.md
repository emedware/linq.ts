## MODIFIED Requirements

### Requirement: Native write verbs on tables

Every table root SHALL expose `insert/insertGet/update/updateGet/delete/deleteGet/deleteFrom/deleteFromGet/upsert/upsertGet/mergeFrom/mergeFromGet` directly, delegating to its owning store's `execute`/`executeReturning` with itself as target. No read-only root type SHALL remain; misuse of verbs on non-writable entries SHALL throw at run time. No `directCrud()` composition step SHALL be required. Memory writes SHALL require their feature plugin or `mem`; provider-native writes SHALL not.

#### Scenario: Verbs without composition
- **WHEN** calling `mem.from(rows).update({ id: 1 }, { age: 2 })` with `mem-update` or the full `mem` plugin enabled
- **THEN** the update executes against `mem` with the same root identity and no wrapper is constructed.

#### Scenario: Run-time verb misuse
- **WHEN** a verb is invoked on an entry that cannot be written
- **THEN** it throws at run time with an explicit error.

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
