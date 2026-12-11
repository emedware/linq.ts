# Spec Delta

## ADDED Requirements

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
