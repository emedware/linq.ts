# lq-parity-continuations Specification

## Purpose

Clauses after `select … into g` or `group … into g` query the continuation scope,
as in C#, rather than being untested or mis-scoped.

## Requirements

### Requirement: Post-into where orderby join

The system SHALL support `where`, `orderby`, and `join` clauses after a
`select … into g` or `group … into g` continuation, operating on the `g` scope
with the same desugaring as top-level clauses — including aggregate `where`
predicates (`g.count()`, mixed key + aggregate) via the HAVING stage.

#### Scenario: Filter the continuation
- **WHEN** running `` lq`from u in ${users} where u.age > 20 select u.age into a where a > 25 select a` ``
- **THEN** rows equal `from(users).where(u => u.age > 20).select(u => u.age).where(a => a > 25)`.

#### Scenario: Order the continuation
- **WHEN** running `` lq`from u in ${users} select u.age into a orderby a descending select a` ``
- **THEN** rows are descending ages.

#### Scenario: Aggregate filter on the group continuation
- **WHEN** running `` lq`from u in ${users} group u by u.deptId into g where g.count() > 1 select { dept: g.key, n: g.count() }` ``
- **THEN** only groups satisfying the aggregate predicate are returned, with byte-identical rows on every provider.
