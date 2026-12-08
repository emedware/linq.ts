# Spec Delta

## ADDED Requirements

### Requirement: Sync read emission uses injected sync from

Compiled sync read templates SHALL route base-root detection through the injected sync `__from` helper rather than a bare `from` reference.

#### Scenario: Plain iterable read source compiles

- **WHEN** compiling `` lq`from n in ${plainIterable} orderby n select n` `` for a sync bundle
- **THEN** the emitted code calls the injected sync `__from` for non-queryable bases (no `ReferenceError`), returns the same rows as the runtime tag, and the bundle imports `from` only from the sync entry.

### Requirement: Sync write emission targets sync helper

Compiled sync write templates SHALL call the sync emit helper constructing the sync write-only shape.

#### Scenario: Sync insert emits sync helper

- **WHEN** compiling `` lq`insert in ${targets} from e in ${source} where e % 2 === 0 select e` `` for a sync bundle
- **THEN** the emitted call targets `constructLqEmitWriteSync` (sync dispatch), evaluates each referenced placeholder once at construction, keeps guards at execution, and matches runtime write results and diagnostics.
