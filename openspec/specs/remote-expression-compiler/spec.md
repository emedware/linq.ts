# remote-expression-compiler Specification

## Purpose

Total, parameterized translation of the core `DbValue` expression tree to Knex/SQL so every local expression that parses also executes remotely.

## Requirements

### Requirement: Nested predicate compilation
All `where()` predicates composed of comparison, `&&`/`||`/`!`, arithmetic sub-expressions, string predicates, null checks, and column-vs-column comparisons compile to parameterized SQL.

#### Scenario: Nested boolean and arithmetic predicate
- **WHEN** querying `where(u => u.age > 18 && (u.name.startsWith('A') || u.salary + 1000 > 60000))`
- **THEN** the provider emits bound parameters (no string interpolation of values) and returns the same rows as the Array provider.

### Requirement: Expression projection compilation
`select()` projections over columns, arithmetic, string transforms, `??`/`?:`, and boolean CASE expressions compile to aliased select expressions.

#### Scenario: Computed projection
- **WHEN** selecting `(u) => ({ name: u.name.toUpperCase(), bonus: u.salary * 1.1, flag: u.age >= 18 })`
- **THEN** each row contains the computed `name`, `bonus`, and boolean `flag` (boolean markers round-tripped).

### Requirement: Aggregation selector compilation
`count/sum/avg/min/max` compile their lambda selector to a SQL aggregate over the filtered query.

#### Scenario: Filtered sum
- **WHEN** running `from('users').where(u => u.department === 'HR').sum(u => u.salary)`
- **THEN** the result equals the Array provider result and the test fails if the SQL contains `[object Object]`.

### Requirement: GroupBy aggregation translation
`groupBy(key, (key, items) => ({...}))` translates `items.count()/sum()/avg()/min()/max()` and key references to `GROUP BY` + aggregate selects.

#### Scenario: Department stats
- **WHEN** grouping by `department` with `count` and `avg(age)`
- **THEN** one row per department with correct aggregates matches the Array provider output.

### Requirement: Parameterized collection membership compilation
Knex SHALL compile supported inline or bound collection membership into one SQL statement using value-list IN for non-null elements and bound parameters for all values. Empty collections MUST compile to false without invalid empty IN syntax. Null handling MUST yield the defined boolean membership result under negation and projection. Compilation MUST NOT materialize source rows or issue per-value queries.

#### Scenario: Inline or bound value list
- **WHEN** executing inline array, bound array, or bound Set membership with non-null values, including a string containing SQL punctuation
- **THEN** one SQL statement contains IN placeholders with the values in bindings and no value interpolation.

#### Scenario: Nullable membership and negation
- **WHEN** filtering nullable values with membership against `[1]`, `[null]`, `[1, null]`, or `[]`, and their negations
- **THEN** results match memory evaluation and each negation includes exactly the rows excluded by membership.

#### Scenario: Membership projection
- **WHEN** selecting a membership flag for matching, non-matching, and null fields
- **THEN** returned flags are JavaScript booleans rather than SQL nulls or unconverted numeric markers.

#### Scenario: Existing expression scopes
- **WHEN** membership wraps a supported scalar expression or a join-qualified column
- **THEN** compilation preserves expression bindings and column qualification within the same SQL statement.
