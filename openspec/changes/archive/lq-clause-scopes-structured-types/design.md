# Design

## Context

See proposal.md for motivation. `typecheck.ts` gates reads through `analyzeSingleFrom`, represents properties as display strings, and exposes one `visibleVars`/`resolveVar` pair per template. `findMemberContext` rejects deeper paths. `index.ts` adapts TypeScript types into flat member maps. Parser clauses already carry source spans, and desugaring implements join/group/continuation visibility.

The active `lq-editor-navigation-refactoring` change adds identity consumers in `navigation.ts` and `projectIndex.ts`. Its exclusions are deliberate boundaries of that earlier change, superseded here only for analysis. This change must preserve safe navigation/refactoring without promising full new refactoring coverage. The main language-server spec's explicit unsupported-scope requirements are modified by this delta; runtime specs remain unchanged.

## Goals / Non-Goals

**Goals:** One source of clause-local binding truth for all editor features; lazy structured types; browser-compatible host separation; exact original offsets and stable declaration identity within a document snapshot.

**Non-Goals:** A JavaScript type checker, control-flow narrowing, arbitrary call inference, dynamic computed properties, runtime API changes, playground UI, or worker transport. No automatic expansion of rename coverage where provenance is ambiguous.

## Decisions

### Clause and expression scope snapshots

Introduce a shared analysis module in `apps/editors/src` and expose it through a dedicated package subpath. Build an ordered scope graph from shared parser clauses, retaining before/after environments and expression-specific environments (notably join keys). Bindings carry declaration-span-based IDs, source/projection provenance, and type handles. Resolve a name by cursor/clause position rather than from a template-wide name list.

Additional `from` resolves the source in the preceding scope and then introduces its element binding. `let` resolves its initializer before introduction. Ordinary joins expose key bindings according to runtime rules and carry both rows forward. Group joins replace the inner variable with a collection alias while keeping outer bindings. Recognize the existing `DefaultIfEmpty` pattern and preserve null extension or an explicit default's type. Select/group continuations replace the prior environment; later joins and sources extend that new environment. Scope transitions are tested against existing runtime acceptance cases, including key-side restrictions and repeated continuations.

Alternative: special-case each editor feature independently. Rejected because completion, diagnostics, and rename would disagree about variable lifetime.

### Lazy structured type graph

Use host-neutral type handles and operations for display, member enumeration/lookup, collection element, and union/nullability inspection. Represent unknown, scalar/literal, object, collection, union, nullable, and grouping forms. Preserve property identity/provenance separately from display text. Request-local memoization and cycle/depth guards prevent recursive expansion; never parse display strings to recover types.

The TypeScript adapter retains compiler types and symbols behind opaque handles, using checker APIs on demand, including inherited/generic members. A schema adapter supplies equivalent operations without compiler objects. Shared analysis results contain spans, display data, and opaque identity IDs rather than serializable compiler objects; future worker transport is separate.

For unions, enumerate members shared by all known non-null alternatives and union their result types. Keep null/undefined in displays and downstream types; do not infer narrowing from predicates. Unknown alternatives prevent unsupported certainty. Preserve current definite literal comparison checks, extending them only when all relevant alternatives establish a mismatch. Do not introduce a general null-access diagnostic in this change.

Alternative: eagerly recursive member maps. Rejected for recursive types, large programs, identity loss, and browser overhead.

### Bounded expression inference and cursor recovery

Use Acorn expression nodes plus existing LQ normalization and source maps for literals, binding/member references, object projections, receiver shorthand, aliases, and collection elements. Model only language-supported group operations and their aggregate selector parameter types. Other calls/computed expressions yield unknown for their result while independently known projection fields survive.

Walk static nested paths segment by segment. Completion recovers a trailing dot or partial member without requiring a valid whole expression; use parseable clause prefixes and cursor-local scanning with interpolation/string exclusions. Never fabricate scope across a malformed declaration or continuation. Map diagnostics and replacement spans through the original-body mapping, including repeated text, Unicode, CRLF, and shorthand.

Alternative: generate a complete virtual TypeScript file per query. Rejected as the primary model because a schema-only browser consumer must share behavior without a compiler, and source/identity mapping would become a second semantic model.

### Shared consumers and safe migration

Adapt diagnostics, hover, completion, binding/reference collection, and project indexing to position-aware lookup. Keep old flat interfaces as short-lived adapters for existing callers/tests only; migrate all consumers before removing them. Source property references preserve declaration identity; projection output keys are synthetic identities, distinct from the referenced source. Existing refactorings must either resolve a unique correct identity or decline safely. No spelling-only matching across scopes.

#### Plugin integration rules (verified by live-plugin failures, 2026-12-12)

- **Rich adapter as the single shared source for reads.** The editor plugin builds one structured analysis per template per request from the TypeScript adapter and shares it across that request's diagnostics, hover, completion, and completion-details work. Legacy flat analysis SHALL NOT run first for reads: a non-null legacy result can be incomplete (nested paths unresolvable, wrong clause scope) while appearing authoritative, which preserves the integration gap instead of closing it. `getSemanticDiagnostics` memoizes the per-template analysis in a request-local map (no cross-request cache; that belongs to `optimise-lq-langserv`); hover/completion/details build it once per handler call for their single template. Write templates keep the legacy write path (scope graphs are read-only in this change); nested accesses in write expressions preserve existing field checks.
- **Diagnostic ownership split.** Unknown *bare identifiers* are owned exclusively by the syntax validation layer (verified live: one `x` currently yields two diagnostics when both layers report it). The structured layer reports only member-path unknowns whose base binding is visible and whose type is known, plus definite comparison mismatches. Unknown bases, unknown-typed bindings, and bare identifiers are skipped by the structured layer.
- **Display strings are display-only.** The flat `ElementProps` map renders member type text for legacy consumers; it SHALL NOT be converted into structured handles for nested reasoning. A nested path through a display-string property resolves to unknown (never reported as missing). Nested resolution requires structured handles.
- **Unknown-source isolation boundary.** If the initial `from` source cannot be resolved, the shared analysis returns null and the template degrades to syntax-only (preserving the existing contract). Once at least one binding is known, later unresolvable placeholders (additional `from`, join sources) become unknown-typed bindings that suppress only their own member feedback while known bindings keep full feedback.
- **Navigation/rename stay conservative.** Definition gains a variable-only structured branch for multi-scope templates (binding declaration spans from the scope graph); nested member definitions decline to native. Spelling fixes and rename keep legacy behavior where identity is ambiguous; plugin-level tests verify continuation scope isolation (reused names resolve to the continuation declaration, never the earlier binding).

Expose a browser-compatible `@linq.ts/lq-editors/analysis` export and build entry containing no VSCode, Node, or TypeScript-server imports. Reuse shared parser helpers through browser-compatible dependency paths; split a neutral helper export from the build-plugin entry if its dependency closure prevents a browser bundle. Do not import the editor plugin entry from analysis. Validate the actual browser bundle rather than relying on current comments labeling the plugin Node-only (the playground already imports that entry).

## Risks / Trade-offs

- Scope drift from desugaring → fixtures compare binding visibility with runtime acceptance cases; reuse parser helpers and extract shared pure transitions where appropriate without altering runtime behavior.
- False confidence from partial inference → explicit unknown types and localized fallback; no speculative diagnostics or edits.
- Rename regressions during the concurrent navigation change → migrate its consumers in the same implementation, test reused names and unrelated same-spelled nested properties, preserve output keys.
- Large/recursive types → lazy request-local resolution, bounded traversals, cycle guards, no compiler objects cached across programs.
- Nullable/group semantics differ from ordinary arrays → encode actual runtime grouping and null-extension behavior; test explicit defaults separately.

## Migration Plan

1. Add neutral types and scope analysis beside current behavior; verify resolver-only and runtime scope fixtures.
2. Add the TypeScript/schema adapters, then switch feedback and identity consumers together with regression tests.
3. Remove obsolete unsupported-scope gates and tests asserting silence for now-supported scopes, retaining genuine unknown-type cases.
4. Build and verify the analysis subpath and existing extension packaging; update support documentation.

Rollback restores the prior editor entry and exports; no persisted data, query runtime behavior, or schema migration is involved.
