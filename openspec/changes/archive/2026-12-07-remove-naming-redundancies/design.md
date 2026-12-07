# Design

## Context

See proposal.md (Why). Predecessor `restructure-executor-hierarchy` (complete, 9/9 tasks) established `AExecutor` + `AStore extends AExecutor` + `ATable.store: AStore` + `owner: AExecutor`. Verified live state via grep (2026-12-07): `Executor` has no structural implementers (only `AExecutor implements Executor`); `hasScopedTransactions` has no callers; `RoMemSource`/`RwMemSource` have no non-doc references and aren't exported from `index.ts`; legacy Crud aliases are referenced only by in-repo tests/docs (~15 test files) plus published `dist` (rebuilt during apply).

## Goals / Non-Goals

**Goals:** one name per executor/table concept in code, tests, READMEs, docs-site snippets, and spec prose.

**Non-Goals:** behavior changes; `GoogleSheetsProvider` const alias removal is included only if it's a pure alias (verify: `google-sheets/src/index.ts` re-exports); `WriteExecutor` kept if externally referenced.

## Decisions

1. **`AExecutor` without interface.** TypeScript structural typing means `AExecutor<Handle>` in `owner`/param slots accepts subclasses; abstract class blocks direct instantiation but every executor is already a subclass. `CUD` becomes `type CUD<H> = AExecutor<H>` — zero members to drift. Alternative (keep interface for third-party impls): rejected — nothing implements it, and the shared `check` guard is the point of inheritance.
2. **Capability ladder collapse.** `beginTransaction`/`beginScopedTransaction` both move to `AStore` (abstract `beginTransaction` stays abstract; `beginScopedTransaction` gets no default — each store keeps its impl). `Transaction`/`ScopedTransaction` extend `AExecutor`. `hasScopedTransactions` probe deleted with its only definition site. `add-versioned-cud` prose unaffected (verified: no code refs).
3. **Alias deletion, not deprecation.** The `Crud` names were introduced days ago in `cud-collapse`, not a stable public release (`packages/knex`, `packages/idb` are `private: true`; core is `0.1.0`). Tests switch to canonical names in the same change; no deprecation window.
4. **Spec prose refresh without deltas.** `skip_specs: true` (no requirement changes); spec/reference text edits (`cud-array`, `cud-knex`, READMEs, docs-site) ship inside tasks 3.x as doc hygiene, validated by `openspec validate`.
5. **Rebuild order.** Core `tsdown` rebuild between core edits and dependent typechecks — same as predecessor; `dist/` is gitignored build output (verify) and not committed.

## Risks / Trade-offs

- [Risk] `add-versioned-cud` branch references old names in prose/tasks → Mitigation: flag in its change notes; no code conflict (no shared files beyond prose).
- [Risk] External users import deleted aliases → Mitigation: `0.1.0` + private provider packages; migration is mechanical rename, noted in proposal.
- [Risk] `WriteExecutor` turns out to be referenced by lq/desugar or EFL stubs → Mitigation: task 1.4 checks first, keeps it if referenced.

## Migration Plan

Single breaking rename batch with predecessor's notes: `Executor` → `AExecutor`, `CUD` still importable (alias), `*Crud*` → `*Store`/`*Table`. Rollback: revert working tree (no data migration).
