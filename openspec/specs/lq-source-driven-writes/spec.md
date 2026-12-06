# lq-source-driven-writes Specification

## Purpose

Lets `lq` move data from one table to another for every write operation: updates and
deletes whose matched rows come from a selection over another table, alongside the
existing source-driven insert.

## Requirements

### Requirement: Source-driven update grammar

LQ SHALL accept `update u in ${target} from s in ${source} on <target-key> equals
<source-key>` followed by optional repeated `where` clauses and a terminal object
`select` patch. The `on`/`equals` keys address both range variables; other join shapes
(`join`, `group`, `orderby`, second `from`) SHALL stay rejected with clause-index
diagnostics.

#### Scenario: Update from another table

- **WHEN** parsing `update u in ${users} from s in ${staged} on u.id equals s.id where s.active select { name: s.name }`
- **THEN** it produces a deferred update retaining the target, the source, both range
  variables, the join keys, the filter, and the patch, and performs no writes during
  construction.

#### Scenario: Join-key scope error

- **WHEN** an `on`/`equals` key references an unknown range variable
- **THEN** construction rejects with a clause-index diagnostic naming the variable.

### Requirement: Source-driven delete grammar

LQ SHALL accept `delete u in ${target} from s in ${source} on <target-key> equals
<source-key>` followed by optional repeated `where` clauses and no terminal `select`.
A terminal `select` on a source-driven delete SHALL reject like its single-target form.

#### Scenario: Delete from another table

- **WHEN** parsing `delete u in ${users} from s in ${gone} on u.id equals s.id where s.retired`
- **THEN** it produces a deferred delete retaining the target, the source, both range
  variables, the join keys, and the filter, and performs no writes during construction.

### Requirement: Join-matched dispatch and guarantees

Source-driven `update` SHALL lower to the existing `mergeFrom` command with
`whenMatched` computing the patch; source-driven `delete` SHALL lower to the
`deleteFrom` command (see `add-delete-from-cud`) with the join match. Both SHALL
validate source readability and target binding before
evaluating the source, read the source once per execution, and leave the target
untouched when source reading, projection, or match planning fails. `count` SHALL
report affected rows; `toArray` SHALL report post-images (`update`) or pre-images
(`delete`) where the provider supports returning, rejecting before mutation otherwise.
The pair `where` filter SHALL fold into the join match so each provider executes
one command; providers without `deleteFrom`/`mergeFrom` support SHALL reject
explicitly before mutation.

#### Scenario: Table-to-table update

- **WHEN** staged rows match target rows by key and the patch selects staged fields
- **THEN** only matched targets change, unmatched source rows are ignored, and the
  affected count reflects the matched rows.

#### Scenario: Table-to-table delete

- **WHEN** gone rows match target rows by key under the filter
- **THEN** exactly the matched targets are removed and other rows are untouched.

#### Scenario: Failure leaves target untouched

- **WHEN** source projection fails partway through evaluation
- **THEN** no write command is dispatched and the target keeps its prior rows.

### Requirement: Write options on source-driven updates and deletes

`writeOptions` SHALL configure source-driven `update`/`delete` with the same
`expected`, `allowFullTable`, and `extra` forwarding as single-target writes.
Predicate-free source-driven `update`/`delete` SHALL still require explicit
`allowFullTable`; a bare join SHALL NOT imply it.

#### Scenario: Full-table guard

- **WHEN** a source-driven `update` has no `where` and no full-table opt-in
- **THEN** execution rejects without mutation.
