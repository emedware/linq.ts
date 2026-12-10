# Design

## Context

See proposal.md for motivation. lqPlugin.transform validates before compileSource; compileSource skips invalid templates relying on its caller, while compileBody separately analyzes and re-runs desugar with stub values. analyzeStructureInner and emitMethodCalls independently track scopes. Runtime executeOps already carries outer variables through selectMany and rebases select-into join keys.

Current explicit compiler gaps are live outer scopes across member-from, scalar select-into joins and left joins after select-into. The analyzer also has generic null returns and ordering-continuation rejection, so removing three branches alone is insufficient. Group-into where already compiles with key pushdown/HAVING.

There are existing spec conflicts: lq-parity-continuations promises ordering and joins after both kinds of into, while actual shared validation rejects some of those shapes and lq-build-plugin explicitly preserves group-into join rejection. This change uses the current tested shared language acceptance boundary and exposes that discrepancy here; it does not silently implement new syntax or weaken validation to accommodate emission. The modified compiler spec removes contradictory compiler-only exceptions.

## Goals / Non-Goals

**Goals:** One language acceptance boundary; complete parser-free lowering in both flavors; runtime-equivalent scope, bindings, errors and provider routing.
**Non-Goals:** Making arbitrary TypeScript compile, adding missing provider capabilities, legalizing currently language-invalid clauses, automatically materializing queries or keeping runtime lq as fallback. “Only language errors” describes the compiler's template acceptance, not immunity to dependency, host-syntax, build-tool or infrastructure failures.

## Decisions

### Share validated structural information

Introduce a normalized build-time query plan shared by language validation and emission, reusing current parser/splitters and validation diagnostics. Keep expression validation in the existing language layer; separate it from query execution and concrete provider capabilities. Carry source placeholder indexes, scoped expressions, continuation shape, joins/groups and required generated operations in the plan.

Refactor incrementally around existing analysis/runtime operations rather than replacing the parser or writing another runtime interpreter. A parallel list of new ad hoc special cases was rejected because generic null returns and stub divergence could keep producing accepted-but-uncompilable shapes. A shared plan does not require bundling the build-time plan builder: output remains direct fluent calls plus parser-free lifecycle/guard helpers.

Build validation must not evaluate user expressions, enumerate inputs or depend on arbitrary placeholder stub contents. Retain proven expression checks, but remove a second stub execution as an independent compiler acceptance gate. Real source type, provider restrictions and scalar insert eligibility remain at their existing runtime phase. Internal compiler errors must remain visible as defects, never translated into a supported “valid but uncompilable” class or silently ignored.

### Carry range scopes through flattening

Represent each live range variable as an expression rooted at the current emitted row. At member-from, produce a transparent carrier only when later clauses need earlier variables; update the scope map through where, let, projection, grouping and nested member-from stages. Reuse AST-safe identifier rewriting so object keys, member names, shadowed lambda arguments, strings and placeholder identifiers are not accidentally rewritten.

Preserve runtime null/empty member behavior and iteration order. Use the existing selectMany sequence operation and generated carrier projection, not toArray or eager mutation. Nested chains need explicit tests for each retained outer variable. Memory execution is required; where a provider already rejects member-from at execution, compiled code must preserve that provider failure rather than forcing client execution.

### Rebase continuation joins without changing provider behavior

Identity select-into remains a scope rename; object projection remains the existing provider-addressable projection path. For scalar joins, derive the key rebasing from runtime select-into logic and emit provider-addressable keys rather than assuming a projected scalar is an object column. For left joins, consume the pending groupJoin into a native left join with correctly rebased keys and fused projection/default handling.

Keep emitted SQL joins on the provider; do not inject wrapping projections or helper lambdas that parse on memory but fail SQL translation. Include SQLite toSQL/statement-budget checks for scalar, identity and object continuations, plus chained continuations. Keep original shape/default and duplicate-match semantics. If a data/provider-specific case already fails at runtime, compilation still succeeds and execution retains that explicit failure.

### Full coverage, not a closed list of exceptions

For every existing runtime language-valid fixture, require transformation in async and sync flavors; add combinations around carried scopes, continuations, let, placeholders and join/group/default interactions. Language-invalid fixtures must fail the real plugin in both modes with the shared diagnostic. This preserves current ordering and group-join language restrictions until separately changed; any ordering shape already accepted must compile.

Review every analyzer null/reject return and stub re-run catch against this corpus while implementing. No item can remain solely as “compiler unsupported”; it must be covered by shared validation or emitted. Retain compileSource's existing invalid-entry API behavior unless a demonstrated need warrants a separate API change; enforce the build guarantee through lqPlugin.transform, which owns validation.

### Preserve output and packaging contracts

Use existing flavor emission: async bind snapshots and sync hoisted const snapshots, placeholders once in original evaluation order, no execution at build time. Temporary identifiers must be hygienic across multiple templates and user variables. Sync feature injection must include generated sequence/join work, remain deduplicated and exclude unrelated features; async compilation remains provider-neutral.

Test actual plugin transforms and packed bundling with an ambient tag and no runtime value. Parse transformed code to find surviving configured-tag templates rather than grepping the word lq, which can legitimately remain in imports/types/comments. Assert compiled helper dependency graphs stay free of parser/desugar/acorn, and retain sourcemap assertions. Runtime SQL providers may independently parse fluent lambdas; the parser-free guarantee concerns the LQ emitted path and existing sync bundle contract.

### Documentation

Correct packages/lq/skills/build/SKILL.md, README, source comments and apps/docs-site plugin/syntax snippets. Show validate-only as an explicit runtime mode and compile-only ambient globals without fallback globalThis.lq assignments. State the shared language boundary and execution-time limits with former-gap examples. Keep historical archive files unchanged. Neighboring proposed parity/release changes can consume these cases when implemented, but this fix has standalone acceptance checks.

## Risks / Trade-offs

- [Refactoring validation accidentally shrinks the language] → Freeze current valid/invalid corpus and add acceptance equivalence tests before moving gates.
- [Scalar rebasing changes SQL or default semantics] → Compare runtime results/errors plus actual SQLite joins, bindings and statement budgets.
- [Carrier rewriting corrupts scope] → AST-aware rewrites and nested/shadowed identifier cases.
- [Helper-generated operations leak features] → Isolated sync tarball bundle and dependency-absence checks.
- [Finite corpus misses valid combinations] → Add bounded clause-combination coverage and make shared plan emission exhaustive by operation kind.

## Migration Plan

First pin acceptance and current execution semantics. Introduce the shared structural plan, then carry scopes and continuation joins, then replace old compile-error assertions with execution parity. Add whole-transform and packed-output checks, update docs/skill, and run full verification. No user-data migration or configuration changes. Rollback reverts compiler/docs changes together; retain the new regression cases as evidence of unresolved coverage rather than changing language validity.

