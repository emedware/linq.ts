# Spec Delta

## MODIFIED Requirements

### Requirement: Direct write mixin

`from()` roots SHALL expose `DirectWrites<Entry>` (`insert` / `update` / `delete` / `upsert` / `mergeFrom`, each with a `*Get` variant) as native class members, delegating to the owning store's `execute` / `executeReturning` with the root as target. Derived views SHALL be returned without verbs. Providers SHALL implement this via `ATable`, not via `overProto` views or binding tokens.

#### Scenario: Direct methods delegate
- **WHEN** calling `table.update(match, patch)` on a table root
- **THEN** the owning store receives `execute(target, { kind: 'update', match, patch })` with the same target identity.

#### Scenario: Read-only roots stay plain
- **WHEN** `from()` returns a derived view
- **THEN** the view exposes no `DirectWrites` methods (`'update' in view` is false).

## REMOVED Requirements

### Requirement: Engine / provider separation
**Reason**: Collapsed — providers expose verbs natively via AStore/ATable; no engine import or userland directCrud composition remains.
**Migration**: Use `mem.from(rows)` / `provider.from(...)` directly instead of `directCrud(provider).from(...)`; every root is a table, derived views stay verb-free.
