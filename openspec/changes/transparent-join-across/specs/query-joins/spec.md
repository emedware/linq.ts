# Query joins delta

## MODIFIED Requirements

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
