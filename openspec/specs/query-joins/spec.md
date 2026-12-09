# query-joins Specification

## Purpose

Correlated queries across two sources with identical in-memory and SQL semantics.

## Requirements

### Requirement: Inner join
`join(inner, outerKey, innerKey, (o, i) => result)` returns matched pairs projected through the result selector.

#### Scenario: Users with departments
- **WHEN** joining `users` to `departments` on `deptId`
- **THEN** only users with a matching department are returned, projected as specified, identically on both providers.

#### Scenario: Transparent cross-context inner join
- **WHEN** joining queries from different execution contexts and the join-across entry is imported
- **THEN** the join resolves via the configured policy at terminal time (smallest-side download by default within limits, pushdown only with transfer opt-in) and returns the same rows as the explicit cross-source runner.

### Requirement: Left join
Left join preserves all outer rows, with `null`-extended inner fields where unmatched.

#### Scenario: Users with optional manager
- **WHEN** left-joining `users` to `users` (manager) on `managerId`
- **THEN** manager-less users still appear with `null` manager fields on both providers.

#### Scenario: Transparent cross-context left join
- **WHEN** left-joining queries from different execution contexts and the join-across entry is imported
- **THEN** unmatched outer rows are null-extended and matched rows follow the same pair order as the explicit runner.

### Requirement: Explicit cross-source execution
The system SHALL provide an async join over two independently executable sources, including iterable and remote inputs in either position. Each remote query SHALL run in its own execution context. The join SHALL respect each input's existing filters, projection, ordering and paging before matching.

#### Scenario: Two unrelated SQL servers
- **WHEN** joining filtered queries from separate servers with identical table names
- **THEN** each query uses its own server and the result includes only matches between those two filtered inputs.

#### Scenario: Paged destination
- **WHEN** a destination query has an ordered limit and a key filter can run only before that limit
- **THEN** the system uses a strategy that preserves the originally selected page.

### Requirement: Cross-source match semantics
Cross-source inner and left joins SHALL use core key equality for scalar and composite keys. They SHALL preserve duplicate pairs and evaluate any additional match condition before deciding whether to emit a null-extended outer row. Optimized execution SHALL preserve the result of the core in-memory join, including input-relative order.

#### Scenario: Duplicate keys and additional conditions
- **WHEN** duplicate keys yield several pairs and a range condition rejects every pair for one outer row
- **THEN** a left join emits one null-extended result for that row and emits all qualifying pairs for the other rows.

#### Scenario: Equality differs across providers
- **WHEN** the provider cannot establish compatible matching for the supplied key types
- **THEN** the system uses only a candidate filter that cannot omit a core match, or evaluates the join locally.

### Requirement: Bounded strategy selection
The system SHALL choose among supported pushdown and local execution using known input bounds, payload sizes and optional estimates. It SHALL enforce finite, configurable limits on execution and SHALL avoid exact remote count preflights. When execution exceeds a limit, it SHALL report the exceeded limit without returning a partial result.

#### Scenario: Small input and large remote relation
- **WHEN** a small input fits the pushdown limits and the destination supports a selective bound-key lookup
- **THEN** the system can request matching candidates without first downloading or counting the destination relation.

#### Scenario: Unknown remote sizes
- **WHEN** two remote inputs have unknown cardinalities and execution exceeds a configured read or result budget
- **THEN** the operation fails with the exceeded budget and publishes no partial result.

### Requirement: Cross-provider data movement control
The system SHALL honor caller controls over transferring source-derived keys or rows to a remote destination. Only columns needed by the selected pushdown strategy SHALL be sent.

#### Scenario: Independent remote sources
- **WHEN** the caller does not authorize transfer between the two remote sources
- **THEN** reads remain independent and any join executes in the client within its limits.
