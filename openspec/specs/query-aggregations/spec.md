# query-aggregations Specification

## Purpose

Scalar aggregates over filtered and paginated sequences with defined empty-sequence behavior.

## Requirements

### Requirement: Count with optional predicate
The system SHALL provide `count(pred?)` returning the number of rows (optionally matching the predicate) in the current window.

#### Scenario: Total and filtered count
- **WHEN** running `from(users).count()` and `from(users).count(u => u.age > 26)` over 2 users
- **THEN** results are `2` and `1` on both providers; Knex uses one `COUNT(*)` statement.

### Requirement: Sum avg min max over selectors
The system SHALL provide `average(selector?)` as an alias of `avg(selector?)`; `min/max/average` over an empty sequence SHALL throw `InvalidOperationException` (matching .NET), while `sum` returns `0` and `count` returns `0`.

#### Scenario: Average alias matches avg
- **WHEN** running `from(users).average(u => u.age)` and `from(users).avg(u => u.age)` over 2 users
- **THEN** both return the identical mean on both providers; Knex selects `AVG(<expr>)`.

#### Scenario: Empty min/max/average throw
- **WHEN** running `from(users).where(u => u.age > 100).min(u => u.age)` (and `max`/`average`)
- **THEN** both providers throw `InvalidOperationException` naming the operator.

#### Scenario: Empty sum/count stay zero
- **WHEN** running `sum` and `count` over the same empty query
- **THEN** both providers return `0`.

#### Scenario: Salary statistics
- **WHEN** running `sum(u => u.salary)`, `avg(u => u.age)`, `min(u => u.age)`, `max(u => u.age)` over staff
- **THEN** both providers return identical numbers; Knex selects the SQL aggregate raw over the filtered query.

#### Scenario: Aggregates respect the paginated window
- **WHEN** running `from(users).orderBy(u => u.age).skip(1).sum(u => u.age)` and `.count()`
- **THEN** Array and Knex aggregate the window rows only (Knex via subquery when skip/take set), returning `30` and `1` for the 2-user fixture.

### Requirement: CountBy grouped-count shortcut
The system SHALL provide `countBy(keySelector)` returning `Queryable<{ key: Key; count: number }>` with one row per distinct key, equivalent to `groupBy(k,(k,g)=>({key:k,count:g.count()}))`.

#### Scenario: Department headcount
- **WHEN** running `from(users).countBy(u => u.department)` over HR,HR,Eng
- **THEN** the result is `[{key:'HR',count:2},{key:'Eng',count:1}]` (order unspecified) on both providers; Knex emits one `GROUP BY + COUNT(*)`.

### Requirement: Partial predicates for counts
Count and longCount SHALL accept partial-object predicates using shared read matching semantics across memory, Knex, IndexedDB, and supported synchronous/client-evaluated paths. They SHALL preserve existing window semantics and numeric result types. Omitted predicates SHALL retain unfiltered counting, and empty matches SHALL count every row in the applicable window.

#### Scenario: Matching counts
- **WHEN** count and longCount receive `{ active: true }` on rows containing two active entries
- **THEN** both return two on every provider.

#### Scenario: Window and empty cases
- **WHEN** count or longCount receives a partial object on a paginated or empty source
- **THEN** it counts matches according to existing window semantics and returns zero for an empty source.

#### Scenario: Group count
- **WHEN** a grouped inner synchronous sequence counts with a partial object
- **THEN** it returns the number of matching group entries.
