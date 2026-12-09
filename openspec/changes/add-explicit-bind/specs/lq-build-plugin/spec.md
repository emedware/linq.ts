# lq-build-plugin Specification (delta)

## Purpose (change context — not archived)

Compile value placeholders through emitted `.bind()` instead of the `allowValuePlaceholders` opt-in gate.

## ADDED Requirements

### Requirement: Value placeholders compile via emitted bind

The system SHALL compile value placeholders in expression position by emitting `.bind()`: a bare-identifier placeholder (`${k}`) emits `.bind({ k })`; any other placeholder expression (`${k + 1}`) emits `const __vN = (expr)` (global counter, not per-queryable) followed by `.bind({ __vN })`, leaving the `where` lambda untouched. The `allowValuePlaceholders` option is removed; the four structural valid-but-uncompilable cases (pair-carry, `join` after `into`, `where` after `group ... into`, stub divergence) keep their verbose errors.

#### Scenario: Identifier placeholder emits bind
- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k} select e` ``
- **THEN** the output is `__emit.from(entries).bind({ k }).where((e) => (e.stuff > k)).select((e) => (e))` and returns byte-identical rows on mem and knex.

#### Scenario: Complex placeholder emits global synthetic
- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k + 1} select e` ``
- **THEN** the output declares one global-counter `const __v0 = (k + 1)` and chains `.bind({ __v0 }).where((e) => (e.stuff > __v0))`; two templates never collide on `__vN`.
