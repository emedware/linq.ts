# Proposal

## Why

The docs-site teaches three shapes of the same query (lq comprehension, fluent
JS, parameterized SQL) across separate static pages, but readers can never see
them side by side or experiment. An interactive playground at `/playground`
makes the core product thesis tangible ("write the query once, run it
anywhere") and gives every LQ syntax page a "try it live" target.

## What Changes

- New `/playground` route in `apps/docs-site`: two editable CodeMirror panes
  (lq-dsl with highlighting derived from `@linq.ts/lq/grammars`
  `expressionRules`, TS with stock mode), two action buttons (`lq → JS+SQL`
  via `compileBody`, `JS → SQL` via eval + `toSQL()`), and output tabs for
  JS / SQL+bindings / Rows (mem sample data) / IDB plan
  (`extractKeyRange`+`describePlan`).
- Bare identifiers in source positions (`from`/`join … in <src>`) rewrite to
  `table("src")` markers; a `table(name)` helper binds to
  `KnexStore.from(name)` for SQL and `mem.from(sampleRows)` for rows.
- Client-only island: dynamic imports behind `typeof window`/`onMount` so
  SSR/QJS never touches knex/acorn. Connectionless knex instance
  (`knex({client:'pg'})`, sqlite-dialect SQL via `toSQL()`, never connects).
- Sample-query presets (filter / join / group / write); inline
  `LqSyntaxError` display with clause index.
- Nav entry under LQ DSL.

## Capabilities

No spec-level library behavior changes: it exercises only existing public
APIs (`compileBody`, `toSQL`, `extractKeyRange`) from a docs app, plus one
additive-only re-export (`packages/idb/src/index.ts` re-exports the existing
`keyrange` helpers `extractKeyRange`/`describePlan`/`countLeaves` so the docs
app can import them from the package root). No provider/lq semantics altered.

### New Capabilities

(none — docs-app surface, `skip_specs: true`)

### Modified Capabilities

(none)

## Impact

`apps/docs-site` plus one additive-only `packages/idb` barrel re-export
(existing `keyrange` helpers, no behavior change): new
`src/routes/playground/` page, nav entry in `+route.svelte`, CodeMirror
dependency, sample dataset. Follow-ups (write-head SQL tab, dialect switcher,
share-via-URL) are explicitly out of scope.
