# Spec Delta

## MODIFIED Requirements

### Requirement: Compile mode with runtime fallback

The system SHALL offer an opt-in `compile` mode emitting the equivalent
`from(…).where(u => …).select(u => …)` call sequence with sourcemaps; templates
that are not statically analyzable SHALL fall back to the runtime tag unchanged,
never silently diverging.

#### Scenario: Compiled output parity
- **WHEN** compiling `` lq`from u in ${users} where u.age > 25 select u.name` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both
  providers, and non-static templates still run via the runtime tag.

#### Scenario: Compiled continuation parity
- **WHEN** compiling `` lq`from u in ${users} where u.age > 25 select u.age into a where a > 30 select a` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both
  providers, and an unsupported shape still runs via the runtime tag.

## ADDED Requirements

### Requirement: Compile emission slice

Compile emission SHALL cover `select … into` continuations, value placeholders
in expression position on memory/sync roots, longer `from` chains as
`selectMany` continuations, collision-renamed `let` bindings, and double
`orderby` with replace semantics; shapes outside the supported slice fall back
with no error.

#### Scenario: Value placeholders compile
- **WHEN** compiling `` lq`from u in ${users} where u.age > ${min} select { n: ${k} }` `` over a memory root
- **THEN** the emitted calls splice the placeholder expressions verbatim, evaluate each once at construction, and return byte-identical rows to the runtime tag.

#### Scenario: Longer from chains compile
- **WHEN** compiling a third-`from` member chain or a clause after a terminal shape that maps to a `selectMany` continuation
- **THEN** the emitted chain returns byte-identical rows to the runtime tag.

### Requirement: Invalid shapes fail the build

Invalid shapes (missing terminal `select`, duplicate output keys, unresolvable
receivers, write shapes outside the head/filter/object-select grammar) SHALL
fail the build with the runtime-identical diagnostic, never fall back.

#### Scenario: Invalid shape diagnostics
- **WHEN** compiling a template with no terminal `select`, duplicate output keys, or a write shape outside the head/filter/object-select grammar
- **THEN** the build fails with the same clause-index diagnostic the runtime tag throws.
