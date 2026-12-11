# Proposal

## Why

Queries need the same navigation and refactoring support as their surrounding TypeScript: finding a property's declaration, correcting a typo, and renaming a variable or property without leaving stale query references. The planned `lq-editor-completion` analysis supplies original spans and scoped types, but explicitly leaves these actions for a follow-up.

## What Changes

- Add definition navigation from query variables to their query declarations and from direct member accesses to TypeScript property declarations.
- Offer explicit spelling quick fixes for unknown direct members and unknown query variables when close candidates are available; leave type mismatch and structural repairs out of this first scope.
- Rename query-local range variables and all their bound references within the template.
- Extend TypeScript property rename in both directions: initiation from a declaration/native reference or from an LQ member updates native TypeScript locations and symbol-matched LQ member references across the current TypeScript project.
- Reuse the read/write scope boundaries of `lq-editor-completion`, including source-driven write variables. Preserve output field names when query shorthand combines a reference with an output key.
- Preserve configured tags, current unsaved snapshots, native TypeScript behavior in interpolations, and explicit edit previews. No automatic edits occur during analysis.
- Exclude unsupported read join/group/continuation scopes, dynamic/computed property accesses, deeper member chains, arbitrary workspace projects outside the current TypeScript project, general find-references UI, fix-all, and speculative semantic repairs.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lq-language-server`: definition navigation, diagnostic spelling fixes, local binding rename, and bidirectional project-wide property rename for supported LQ scopes.

## Impact

- Depends on implementing `lq-editor-completion` source maps and shared editor analysis first; that proposal remains unchanged.
- `apps/editors/src/index.ts`, `typecheck.ts`, and shared editor-analysis modules: retain TypeScript symbols/declarations, record query bindings/references, proxy definition/code-fix/rename service methods, and collect symbol-matched project references.
- Tests use real multi-file TypeScript projects and edit previews; extension bundles are regenerated through existing scripts. Editor README and `apps/docs-site` document support and exclusions.
- No query runtime API changes or new server process. Unrelated existing work remains untouched.
