# Design

## Context

See proposal.md for motivation and specs/lq-language-server/spec.md for behavior. The current service proxies semantic diagnostics only. Its resolver discards symbols into property-name/type-string maps; diagnostics share code 60100. No definition, code-fix, or rename hooks exist. `lq-editor-completion` plans original source mappings and shared scope analysis but is not implemented yet; this change depends on that implementation.

The installed TypeScript API provides definition/bound-span, code-fix, rename-info, and rename-location methods. Rename locations support prefix/suffix text for shorthand expansion. Unlike a code fix, the language-service rename-location request does not receive the new name, so it must return symbol-aware locations and rely on the client to substitute the requested name.

## Goals / Non-Goals

**Goals:** Extend shared analysis with binding identities, declaration-backed property identities, and original edit spans. Make all actions deterministic and reviewable through native editor commands.

**Non-Goals:** A separate refactoring server, runtime evaluation, text-wide replacement, broadening read scope support, or validating every possible new-name semantic collision without a new-name-aware editor command.

## Decisions

### Retain identities and reference roles

Extend shared analysis with per-template binding IDs and reference records classified as variable use, direct member, receiver shorthand, read output key, or typed write target key. Retain property symbols and declarations alongside existing display types. Resolve aliases and instantiated/inherited properties through canonical declaration identity within the current program; preserve declaration families only when the checker/native rename identifies them as the same property. Do not equate structurally compatible properties by spelling or shape.

Record output-key and reference roles separately: ordinary read aliases never follow a source-property rename. Typed update patch and insert target keys follow their resolved target property; unknown target shapes are unclassified candidates. Shorthand carrying two roles requires expansion to preserve the unchanged role. Alternative: name-only indexing would rename unrelated structural types and projection aliases.

### Native service hooks and definition destinations

Proxy `getDefinitionAtPosition` and `getDefinitionAndBoundSpan`, returning original token spans and either the local query binding declaration or the resolved property's declaration locations. Retain all legitimate declarations, rather than inventing a single location. Forward native calls unchanged inside interpolations and outside recognized LQ positions. New structural API subsets must remain compatible with real TypeScript and existing fakes.

### Small explicit spelling actions

Proxy `getCodeFixesAtPosition`, preserving native fixes and appending LQ actions only for a matching current structured diagnostic. Add diagnostic kind/reference metadata rather than parsing message text or treating every 60100 diagnostic as a typo. Generate visible-binding or known-member candidates using deterministic Damerau-Levenshtein distance: at most one edit for names up to four characters, two for longer names. Sort by distance then spelling and label each replacement explicitly. No candidates means no action; never auto-select a tied candidate or add fix-all IDs.

Each fix carries original source TextChanges. Expand shorthand only where replacing its reference would otherwise change an output alias. Recompute against the current snapshot before returning an action. Alternative: guessing conversions for comparison mismatches changes semantics beyond spelling and is excluded.

### Binding rename remains local

Proxy `getRenameInfo` and `findRenameLocations`. For supported query variables, return only the chosen declaration and its bound references, excluding object keys, property names, strings/comments, and interpolations even when their text matches. Use prefix/suffix edits to preserve shorthand output names. Reject unsupported/ambiguous bindings at rename preparation. Native TypeScript handles names and ordinary rename UI; preview is the review boundary. Local binding identity does not require resolving a source's row type.

### Property rename bridges native and DSL references

Build a request-local index over configured-tag templates in project source files, using current host snapshots and current program types. Scan closed files as well as open files. Skip dependencies/default libraries as query containers; permit property declarations there as navigation destinations, while honoring native rename refusal for noneditable/external targets. Collect native rename locations first and preserve their prefix/suffix edits.

From LQ initiation, select a canonical property declaration/name position and invoke the original native rename methods there; from TypeScript initiation, resolve the native property identity at the requested position. In both paths append all matching LQ reference locations, including typed write keys. Deduplicate exact edits, reject conflicting/overlapping edits, and preserve native rename refusals. Do not invoke proxy methods recursively.

Preflight every potentially matching occurrence before permitting a property rename. Unsupported query shapes or unknown sources with a same-spelled candidate cannot be classified safely: decline the rename with a clear reason, including when initiated in native TypeScript. This conservative policy avoids silently returning native-only partial edits. Unrelated names in strings/comments and read output aliases are not candidates. If a candidate scan or type resolution fails, decline rather than omit it. Identity indexing is per request initially; no stale symbols survive a program change. Scope is the current project, not all configured projects in a workspace.

Alternative: searching only the active file breaks project-wide rename. Delegating TypeScript initiation untouched breaks the reverse direction. A persistent index could improve latency but needs additional invalidation machinery and is deferred until measured.

### Shorthand and old client support

Use TypeScript rename prefix/suffix support when a token represents both a changing reference and a stable output key. For example, a read projection shorthand for property `name` expands to the equivalent explicit projection preserving output key `name` while the source member changes. For target-field shorthand, preserve its value binding while changing the target property key. If the caller cannot represent required prefix/suffix edits, decline the rename instead of changing output shape. Quick fixes can return full explicit TextChanges directly.

## Risks / Trade-offs

- [Conservative project preflight blocks some otherwise native renames] → Explain the unclassifiable query candidate and document supported scope boundaries; never promise complete updates while omitting known candidates.
- [Alias/inheritance/instantiation identity drift] → Real multi-file checker tests cover imported aliases, inherited members, unrelated same-spelled fields, and ambiguous unions; decline genuinely ambiguous targets.
- [Project scan latency] → Resolve types lazily for candidate names, honor cancellation where available, and avoid arbitrary result caps that produce partial edits.
- [Shorthand changes output shape] → Role-aware expansion tests assert unchanged read keys and correct write target keys after applying previewed edits.
- [Dirty source disagrees with program] → Use matching current snapshots/programs; decline stale requests and recompute rather than using old offsets.

## Migration Plan

Implement and verify `lq-editor-completion` first. Add identities and reference roles, then definition/fix/local-rename hooks, then the bidirectional project bridge. Regenerate the extension bundle through existing scripts and test the shipped service. Publish through the existing extension channel; rollback installs the previous bundle with no persisted data migration.
