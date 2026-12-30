# view-observation Specification

## Purpose

Let independent consumers observe changes to a repeatable query result and distinguish source activity from visible changes.

## Requirements

### Requirement: Terminal observed query
The system SHALL provide `watch(view, options?)` as the final composition step. Its client-side ObservedQuery SHALL expose observation methods and `toArray()`, `toList()`, `toHashSet()`, `toDictionary()` and `toLookup()` with the original query flavor and collection semantics. It SHALL expose no composition operators, write methods or `read()` alias. Creation SHALL neither execute the query nor create a database object.

#### Scenario: Compose before watching
- **WHEN** a caller watches a filtered query
- **THEN** the original query remains composable and the observed handle rejects further composition at type checking time

#### Scenario: Collection conversion preserves the comparison baseline
- **WHEN** two rows with distinct listener keys share a dictionary key and the consumer materializes a dictionary
- **THEN** the dictionary retains the last value and an immediate changes() on unchanged data reports no differences against both original rows

#### Scenario: Conversion failure
- **WHEN** a lookup selector throws during materialization
- **THEN** the listener remains dirty and retains the previous acknowledged baseline

### Requirement: Independent observation
The system SHALL offer watch(view) for repeatable sync and async queries, preserving plain and promised reads respectively. Each listener SHALL start dirty and acknowledge only its own successful collection materialization or changes(). Checking dirty SHALL execute no query. Known one-shot roots SHALL be rejected before enumeration.

#### Scenario: Two consumers
- **WHEN** one of two new listeners reads successfully without concurrent writes
- **THEN** only that listener becomes clean and ordinary view reads leave both listeners alone

#### Scenario: Failure or overlapping write
- **WHEN** a read fails or a source signal arrives during it
- **THEN** the listener remains dirty and any failure preserves the previous acknowledged snapshot

### Requirement: Scoped source signals
The system SHALL signal committed writes through memory Array and Set roots and visible data changes through the same browser cached-store instance. Derived memory queries SHALL retain all explicit source dependencies. Rollbacks, unrelated tables and sync status alone SHALL produce no signal.

#### Scenario: Joined query
- **WHEN** a memory transaction writes both inputs of a join and commits
- **THEN** the listener receives one coalesced invalidation after commit

#### Scenario: Remote update
- **WHEN** a remote hint triggers sync
- **THEN** the cached view receives a data signal when the pull commits visible changes to its table

### Requirement: External coverage
Listeners SHALL disclose available signal sources and gaps, accept provider or host push signals and explicit invalidate(), and perform no periodic polling or array instrumentation. Explicit reads and exact checks SHALL execute even when clean.

#### Scenario: Direct array mutation
- **WHEN** a caller edits an array row in place outside linq.ts without a signal
- **THEN** dirty may remain false and the next exact check detects a visible difference

#### Scenario: External provider event
- **WHEN** a host forwards an external commit after it becomes queryable
- **THEN** an exact subscriber receives a changed result without requesting a check

### Requirement: Exact observation
changed() SHALL compare the fresh ordered result with the last acknowledged snapshot without consuming it. It SHALL return true before the first acknowledgement. Exact subscriptions SHALL establish an initial result and automatically re-evaluate on signals, emitting only subsequent differences from their last delivered result. Hint subscriptions SHALL require no evaluation. Unsubscription and disposal SHALL stop subsequent callbacks and disposal SHALL release source subscriptions.

#### Scenario: Projection hides an edit
- **WHEN** an unselected field changes after the initial result
- **THEN** a hint fires but changed() returns false and no further exact result is delivered

#### Scenario: Background evaluation
- **WHEN** an exact subscription delivers a modified result
- **THEN** changes() still compares against the consumer's last acknowledged result

### Requirement: Keyed snapshot differences
With a unique string or number key per result row, changes() SHALL return added and removed rows, updated before/after pairs and a changed flag covering order. Only a listener with no acknowledged snapshot SHALL use an empty sequence as its initial baseline. Duplicate keys SHALL fail without acknowledgement. Stored snapshots SHALL be isolated from source and consumer mutations.

#### Scenario: Filter boundary and update
- **WHEN** one row leaves a filter, another enters and a retained row changes projected value
- **THEN** changes() returns one removal, one addition and one update with the original and new values

#### Scenario: Reordering
- **WHEN** only the order of distinct keys changes
- **THEN** changed is true and all three row difference lists are empty
