# lq-build-plugin Specification

## Purpose

The unplugin build plugin validates `lq` templates at build time and optionally
compiles them to equivalent method calls, reusing the `lq` parser as the single
grammar source.

## Requirements

### Requirement: Validate-only mode

The system SHALL scan for `` lq`…` `` templates, parse each with the `lq` parser,
and fail the build with the same clause-index diagnostics the runtime tag throws.

#### Scenario: Typo fails the build
- **WHEN** building a file containing `` lq`from u in ${users} where x > 0 select u` ``
- **THEN** the build fails naming clause 2 and the unknown range variable `x`.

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

### Requirement: CUD runtime and compile parity

Build validation SHALL recognize the shared CUD grammar and diagnostics. Compile mode SHALL construct the same deferred write-only queryable with equivalent target/source guards and lifecycle behavior as runtime mode. Unsupported compile shapes SHALL retain runtime fallback without executing writes during compilation or construction. Source expressions SHALL be evaluated once when constructing the operation.

#### Scenario: Compiled increment
- **WHEN** a computed update template is compiled and its result is consumed twice
- **THEN** it applies one update and returns the same results/errors as the runtime tag.

#### Scenario: Invalid source in compiled query
- **WHEN** a compiled read query receives a dynamically supplied write-only queryable
- **THEN** it rejects through the same runtime guard before consuming that source.

#### Scenario: Bind source expression once
- **WHEN** a target placeholder expression counts its evaluations
- **THEN** compiled and runtime construction each evaluate it once without executing the command.
