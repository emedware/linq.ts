# cud-delete-from Specification

## Purpose

Give source-driven deletes a one-shot command: remove exactly the target rows
matched by a selection over another table, in one atomic execution, on every
provider — including dialects without SQL MERGE.

## Requirements

### Requirement: Source-driven delete command

The CUD contract SHALL accept a `deleteFrom` command with a query source and a
target-to-source match, plus `expected` and `allowFullTable` forwarding like
`delete`. Providers SHALL reject unsupported sources and whole-table matches
without opt-in before changing the target.

#### Scenario: Delete only join hits

- **WHEN** gone rows match target rows by key
- **THEN** exactly the matched targets are removed and other rows are
  untouched.

#### Scenario: Unsupported source rejects before mutation

- **WHEN** a provider cannot execute or materialize the source for `deleteFrom`
- **THEN** it rejects the command before changing the target.

#### Scenario: Whole-table guard

- **WHEN** the match selects the whole table and no full-table opt-in is set
- **THEN** execution rejects without mutation.

### Requirement: Delete-from results and atomicity

`execute` SHALL return the number of removed rows. `executeReturning` SHALL
return independent pre-image snapshots of the removed rows where the provider
can produce returning, rejecting before mutation otherwise. Failure while
reading, matching, or deleting SHALL leave the target unchanged. Duplicate
matches (two source rows hitting one target, or one source row hitting two
targets) SHALL delete each affected target once rather than reject, since
deletion is idempotent.

#### Scenario: Returning pre-images

- **WHEN** two source rows match two target rows on a supporting provider
- **THEN** `execute` reports two and `executeReturning` returns both removed
  snapshots.

#### Scenario: Match failure leaves target untouched

- **WHEN** reading or matching the source fails partway
- **THEN** no delete is dispatched and the target keeps its prior rows.

### Requirement: Direct deleteFrom pendant

`directCrud` roots SHALL expose `deleteFrom(source, match, options?)` and
`deleteFromGet(source, match, options?)` delegating to the provider's
`execute` / `executeReturning` with the root as target, like
`mergeFrom`/`mergeFromGet`.

#### Scenario: Direct methods delegate

- **WHEN** calling `table.deleteFrom(source, match)` on a wrapped writable
  root
- **THEN** the underlying executor receives
  `execute(target, { kind: 'deleteFrom', source, match })` with the same
  target identity.
