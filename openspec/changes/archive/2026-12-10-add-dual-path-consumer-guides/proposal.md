# Proposal

## Why

The docs currently lead with an ORM description and a combined quickstart, obscuring the library's value for small synchronous array and Set transformations. Consumers and coding agents need two clear starting paths with accurate, runnable examples and explicit execution boundaries.

## What Changes

- Present collections and data stores as equally prominent entry paths in one docs site, with a shared operator reference and optional lq syntax in both.
- Add a synchronous collection quickstart and cookbook covering deduplication, joins, grouping, reconciliation, flattening and paging, including native JavaScript equivalents where useful.
- Add focused semantics, import/bundle and data-store boundary guides; align root/package READMEs and installation instructions with actual package availability.
- Ship collection-recipes and data-store-queries consumer skills in core, linking canonical examples and the existing lq-build skill when compilation is requested.
- Verify executable snippets, packaged skill resources, documentation links and representative consumer journeys; reuse the planned packed-consumer release checks when available.

## Capabilities

### New Capabilities

- `consumer-guides`: Two audience-specific learning paths, executable recipes, execution/import guidance, and discoverable packaged agent skills for consuming the library.

### Modified Capabilities

None. Query, provider, plugin and existing lq-build skill contracts remain unchanged. The historical docs-site change exists only in the archive, not in the current capability inventory; this proposal adds a focused consumer-guidance contract without recreating that site's shell specification.

## Impact

apps/docs-site home, layout navigation, search, guide routes, snippets and checks; root and package READMEs; packages/core/skills and packaging metadata; executable example verification and packed-consumer checks. Existing guide URLs remain reachable. No API additions, provider publication changes, new ORM features or deployment are included.
