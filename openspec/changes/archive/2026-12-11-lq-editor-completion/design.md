# Design

## Context

See proposal.md for motivation and scope. `validateSourceWithRanges` currently catches shared validation errors and returns template bounds. The editor discards any finer type-checker locations and likewise pushes template bounds. `LqSyntaxError` has clause identity and fragment text but no original offsets; `ParsedClause` lacks spans. Placeholder marking, receiver expansion, write-head merging, and Acorn's parenthesized expression parsing alter positions. `ElementProps` is a map of property names to strings, sufficient for current comparisons but insufficient to render a named row type reliably.

The TS Server plugin currently intercepts semantic diagnostics only. Native TypeScript already owns interpolation expressions. Existing scope analyzers cover single-source reads and several write bindings; unsupported read scopes deliberately skip program-backed checking. Unsaved script snapshots are already preferred over disk text.

## Goals / Non-Goals

**Goals:** Maintain one source coordinate system and one scope/type analysis for all three editor features. Keep shared runtime validation authoritative and metadata additive.

**Non-Goals:** No TypeScript execution or inference from arbitrary DSL text, no separate LSP process, no expansion of supported read-query scoping, and no new inferred public return signatures.

## Decisions

### Preserve source provenance through transformations

Add optional clause/token source spans and an offset mapping from marked/lowered expressions to the raw template body. Compose that mapping with the absolute body start. Use UTF-16 offsets, matching TypeScript and JavaScript string indexing. Generated receiver tokens map to the original shorthand member; merged write fragments retain provenance for each original clause. Account for the Acorn wrapper offset explicitly.

Validation errors carry optional structured locations, keeping existing message strings and constructor call sites compatible. Token-aware expression errors point to the original property identifier; comparison mismatches cover the comparison. Where no precise range exists, structured clause identity selects the original clause; only unlocatable errors fall back to the full template. Do not locate errors by globally searching repeated fragment text or parsing human-readable messages. Alternative: regex/string search would be smaller initially but cannot identify repeated occurrences or transformed input reliably.

### Share a scoped editor analysis

Introduce an editor analysis result containing template/interpolation spans, original clause spans, visible bindings, and optional resolved row/member types. Reuse existing read/write structural gates and the TypeScript program resolver. Retain the current property-map adapter for comparison checks while retaining the checker type and a display string for row hovers. Resolve only the source element types already supported; do not broaden generic-container unwrapping as incidental work.

Analyze against the current snapshot and program per request initially; avoid cross-request caching and stale type objects. Failures are isolated per template. Alternative: separate hover/completion regex logic would drift from diagnostic visibility and mishandle source-driven writes.

### Extend native TypeScript service hooks

Proxy `getQuickInfoAtPosition`, `getCompletionsAtPosition`, and completion details where needed. Preserve original method binding and forward all arguments. LQ owns only recognized range-variable/direct-member positions in supported DSL clauses. Delegate untouched inside interpolation expressions, quoted literals, outside configured templates, or when analysis cannot establish a supported binding.

Return TypeScript QuickInfo with the original token's text span and checker-rendered type. Complete after `u.` and replace only the identifier prefix for `u.na`; expose member types through completion details using the shared resolver. Completion must not require the entire query expression to parse: recover the cursor-local member context while validating the surrounding scope structure. Limit recovery to member positions rather than guessing arbitrary malformed grammar. Alternative: requiring full Acorn parse would make the most useful `u.` case fail.

### Keep delivery in the existing extension

Regenerate bundles via `emit:vscode`; extend packaged-plugin tests to exercise native service hooks with a real TypeScript program and unsaved snapshots. No new VSCode hover provider or semantic-token legend changes are required.

## Risks / Trade-offs

- [Position drift across lowering] → Explicit provenance mappings and exact source-slice assertions for repeated fragments, receiver projections, placeholders, CRLF, and Unicode.
- [Incomplete syntax creates misleading scopes] → Conservative structural gates and cursor-local member recovery; no invented bindings.
- [Native TypeScript regressions] → Preserve delegation and test interpolations, ordinary code, all forwarded arguments, and missing program cases.
- [Per-request analysis costs] → Restrict work to the requested file/template and resolve types lazily; defer caching until profiling demonstrates a need.
- [Overlapping active spec deltas] → Reconcile this change's mandatory completion/precise-range contract with `lq-editor-syntax-server-analysis` before archival, preserving that change's packaging provisions and independent generic-result work.

## Migration Plan

Land additive source metadata first, then shared editor analysis and service hooks, then regenerate the existing extension bundle and update documentation. Preserve current diagnostic message assertions throughout. Verify the bundled plugin and manual VSCode behavior before release. Rollback uses the prior extension bundle; no persisted data migration is needed.
