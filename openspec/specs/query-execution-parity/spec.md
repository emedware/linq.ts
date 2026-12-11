# query-execution-parity Specification

## Purpose

Provides a deterministic local contract suite and runnable SQL example proving agreement across supported query execution modes.

## Requirements

### Requirement: Explicit execution matrix

The parity command SHALL run shared scenarios through fluent queries, runtime lq, and build-plugin compiled lq on memory and Knex with SQLite. Each required cell SHALL assert independently specified results; unsupported combinations SHALL be documented explicitly and SHALL NOT count as passed coverage.

#### Scenario: Deterministic read matrix
- **WHEN** the local parity command runs
- **THEN** filter/project, ordered paging, bound predicates, select-into joins, and group-into aggregate filters execute in all six required read cells with fixed expected rows and values.

### Requirement: Binding and deferred SQL checks

SQL scenarios SHALL assert that query construction and inspection execute no statements, bound values remain in SQL bindings, and supported same-store joins and grouped reports execute as one statement per terminal.

#### Scenario: Captured value remains parameterized
- **WHEN** each SQL execution mode filters by an explicitly bound string containing a quote and SQL-like text
- **THEN** it returns only the expected matching rows, the text is carried as a binding rather than SQL syntax, and no unrelated rows are modified.

#### Scenario: Deferred join report
- **WHEN** a supported join report is composed, inspected, and then materialized
- **THEN** composition and inspection execute no statements and materialization executes one query returning the fixed expected report.

### Requirement: Mutation and transaction outcomes

Shared write scenarios SHALL verify affected counts and final stored rows for insert, update, and delete across the three execution modes on memory and SQLite. Transaction checks SHALL verify visibility, commit and rollback through the existing transaction API on both capable stores.

#### Scenario: Independent write runs
- **WHEN** each execution mode performs the same insert, update and delete scenario on a fresh seed
- **THEN** affected counts and final rows match fixed expectations and no run inherits mutations from another.

#### Scenario: Callback rollback
- **WHEN** a transaction reads its own writes and then throws a sentinel error
- **THEN** the original error is returned and post-transaction reads show the exact pre-transaction rows.

### Requirement: Runnable local SQL example

A documented credential-free SQLite example SHALL demonstrate a parameterized report and transactional writes with deterministic output and failure exit status. It SHALL be runnable independently of the full test suite.

#### Scenario: Example execution
- **WHEN** a maintainer runs the documented example command
- **THEN** the report and committed write output match documented values, the rollback demonstration preserves prior data, and database resources are released.

### Requirement: Actionable parity failures

The parity command SHALL exit nonzero on any failed required cell and identify the scenario, provider, and execution mode. It SHALL be callable from release verification without external service credentials.

#### Scenario: Mode regression
- **WHEN** a required compiled SQLite scenario produces an incorrect result
- **THEN** the command fails and names that scenario and execution mode instead of silently falling back to runtime lq.
