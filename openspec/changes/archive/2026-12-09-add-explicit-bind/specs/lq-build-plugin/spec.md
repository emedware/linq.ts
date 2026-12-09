# lq-build-plugin Specification (delta)

## Purpose (change context — not archived)

Compile value placeholders through emitted `.bind()` on async, and through hoisted `const` snapshots on sync.

## ADDED Requirements

### Requirement: Value placeholders compile via emitted bind (async) or hoisted const (sync)

The system SHALL compile value placeholders in expression position by flavor: `'async'` (default) emits `.bind()` — a bare-identifier placeholder (`${k}`) emits `.bind({ k })`; any other placeholder expression (`${k + 1}`) emits `const __vN = (expr)` (global counter, not per-queryable) followed by `.bind({ __vN })`, leaving the `where` lambda untouched. `'sync'` emits NO `.bind` call: every placeholder hoists to a `const __vN = (expr)` (same global counter) whose evaluation is the snapshot, with the `where` lambda referencing `__vN`. The `allowValuePlaceholders` option is removed; the four structural valid-but-uncompilable cases (pair-carry, `join` after `into`, `where` after `group ... into`, stub divergence) keep their verbose errors.

#### Scenario: Identifier placeholder emits bind (async)

- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k} select e` `` with the default async flavor
- **THEN** the output is `__emit.from(entries).bind({ k }).where((e) => (e.stuff > k)).select((e) => (e))` and returns byte-identical rows on mem and knex.

#### Scenario: Complex placeholder emits global synthetic (async)

- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k + 1} select e` `` with the default async flavor
- **THEN** the output declares one global-counter `const __v0 = (k + 1)` and chains `.bind({ __v0 }).where((e) => (e.stuff > __v0))`; two templates never collide on `__vN`.

#### Scenario: Sync flavor hoists with no bind call

- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k} select e` `` with `flavor: 'sync'`
- **THEN** the output is `(() => { const __vN = (k); return (__emit.from(entries).where((e) => (e.stuff > __vN)).select((e) => (e))); })()` — no `.bind(` anywhere — and returns byte-identical rows on the sync provider, frozen at evaluation time.
