# lq-static-imports Specification

## Purpose

Shipped bundles contain no dynamic `import()` so the runtime and Knex provider
work under bundlers, edge runtimes, and CSP policies that forbid runtime
code-splitting surprises.

## Requirements

### Requirement: Zero dynamic imports in shipped source

The system SHALL contain zero dynamic `import()` expressions in shipped source
(`packages/*/src`); `stableKey` and `DirectQueryable` in
`packages/knex/src/index.ts` load via static imports or hoisted helpers, and any
remaining test-only dynamic import lives on a documented allow-list with its
cycle justification.

#### Scenario: Grep-clean source
- **WHEN** running `grep -rn "import(" packages/*/src`
- **THEN** no matches, and CI fails on any new one.
