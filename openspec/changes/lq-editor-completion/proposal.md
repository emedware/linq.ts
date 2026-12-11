# Proposal

## Why

Editor errors currently underline entire `lq` templates, making the offending token hard to find. Source types already support some diagnostics, but users cannot inspect those types or complete members while writing queries.

## What Changes

- Map syntax and type diagnostics to original offending tokens or expressions, with clause-level fallback when exact positions are unavailable and template-level fallback only when no clause can be located.
- Ship type hovers for range variables and direct members, and member completion after a dot or partial member name.
- Share source mapping and scope/type information across diagnostics, hover, and completion for single-source reads and the write scopes already understood by `analyzeWriteTemplate`.
- Preserve configured tags, native TypeScript behavior inside interpolations, runtime diagnostic messages, and conservative fallback for unknown sources.
- Fulfill the named `lq-editor-completion` follow-up. Navigation, quick fixes, rename, keyword completion, deeper member-chain inference, join/group/continuation read scopes, and generic result-shape checking are out of scope.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lq-language-server`: precise diagnostic ranges and mandatory type hover/member completion for supported read/write scopes, including incomplete expressions and native TypeScript delegation.

## Impact

- `packages/lq/src/parser.ts`, `plugin.ts`, and relevant placeholder/desugaring helpers: additive source spans and mapping metadata without changing query execution or error strings.
- `apps/editors/src/index.ts`, `typecheck.ts`, and tests: shared editor analysis and TypeScript language-service hooks; generated extension bundle regenerated through existing scripts.
- Editor README and `apps/docs-site`: document supported behavior and limits. No new language-server process or runtime dependencies are intended.
- The active `lq-editor-syntax-server-analysis` change overlaps plugin factory and completion requirements. This proposal replaces its optional completion deferral and whole-template range wording for this scope; its packaging, coloring, and generic-result work remain separately owned. Reconcile overlapping deltas before archival so archive order cannot restore obsolete behavior.
