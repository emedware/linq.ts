# Spec Delta

## Purpose

Parser-free emission for compiled `lq` write templates: analyzable writes lower to direct CUD-verb calls with inlined lambdas, so compiled output imports no `constructLqWrite` helper and bundles no parser/desugar/`acorn` code.

## ADDED Requirements

### Requirement: Parser-free compiled write emission

The system SHALL emit analyzable write templates as direct CUD-verb calls over the carried placeholder bindings (same single-evaluation and fragment-splicing discipline as read emission `emitMethodCalls`), importing nothing from `@linq.ts/lq` at runtime. The helper the emission references (if any) SHALL live in a runtime-neutral module importing neither `acorn` nor `./parser`/`./desugar`, enforced by the import-boundary test.

#### Scenario: Compiled write is parser-free
- **WHEN** compiling `` lq`insert in ${t} from s in ${src} where s.active select { id: s.id }` `` against `core/sync` roots and bundling with no `@linq.ts/lq` runtime import
- **THEN** the output contains no `constructLqWrite`, `desugar`, `unknown range variable`, or `acorn` markers, and executes the same insert as the runtime tag.

### Requirement: Single-evaluation and fallback parity

Compiled write emission SHALL evaluate each referenced placeholder expression exactly once at construction and SHALL fall back to the runtime tag (with `constructLqWrite`) for shapes outside the supported slice, never half-compiling.

#### Scenario: Fallback keeps semantics
- **WHEN** a write template is not statically analyzable
- **THEN** the template is left on the runtime tag unchanged and executes exactly as today.
