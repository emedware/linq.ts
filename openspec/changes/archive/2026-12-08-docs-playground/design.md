# Design

## Context

See proposal.md for motivation. Current state shaping this design:

- `compileBody(body, options)` (`packages/lq/src/plugin.ts:286`) compiles one
  template body to a method-call chain using only acorn + core parsers — no
  I/O, browser-safe. `splitPlaceholders` preserves verbatim `${...}` exprs.
- `KnexStore.toSQL()` (`packages/knex/src/index.ts:269`) builds parameterized
  SQL without executing. `knex({client:'pg'})` needs no connection (proven by
  `tests/cud-merge-pg.test.ts` compile-only tests); sqlite `:memory:` is the
  house pattern but loads a native driver — pg dialect is the safer browser
  bundle (pure JS formatter).
- Docs-site renders via Swelte sync SSR in QuickJS: any playground code must
  live behind `typeof window` / `onMount` dynamic imports (same island pattern
  as search in `src/routes/+route.svelte`). Shiki highlighting is build-time
  static HTML (`scripts/highlight-code.mjs`) — interactive panes need a
  client-side editor instead.
- Single-source highlighting exists: `expressionRules()` ordered rule list in
  `packages/lq/src/grammars.ts`, derived from `grammar-def.ts`.

## Goals / Non-Goals

- Goals: lq body → JS chain → SQL+bindings → rows, all client-side, no
  server; highlighting that cannot drift from the parser; verbatim
  `LqSyntaxError` diagnostics (clause index + fragment).
- Non-Goals: write-head SQL tab (reads first, writes later); dialect
  switcher (pg quoting only in v1); share-via-URL; executing SQL against a
  real DB (sample `mem` rows stand in for results); editing the generated JS
  and pushing it back into the lq pane.

## Decisions

- **CodeMirror 6 over Monaco.** Bundle size: docs-site currently ships zero
  client editor weight; CodeMirror's modular `@codemirror/*` packages keep the
  `/playground` chunk small via dynamic import. LQ mode via
  `StreamLanguage.define` converted from `expressionRules()` order
  (placeholder/string → calls → clause/contextual keywords → member →
  constant → number → operator → punctuation). TS pane uses
  `@codemirror/lang-javascript` typescript mode.
- **Template-body model, not full files.** The lq pane holds a body (no
  backticks/tag). Pre-pass rewrites bare identifiers in `from`/`join … in
  <src>` positions to `table("src")` markers using `splitFromFragment` /
  `splitJoinFragment` from `@linq.ts/lq/plugin` (already public). All other
  `${...}` positions stay user-typed; bare value identifiers (e.g. `minAge`)
  surface as eval-scope lookups with a clear "declare in scope" error.
- **Two eval scopes, one `table(name)`.** `table` binds to
  `knexStore.from(name)` for the SQL path and to `mem.from(sampleRows[name])`
  for the Rows path. Emitted chain is `new Function('table','from', ...)`
  with `from` = mem `from` (emission wraps unknown roots via
  `((__base) => ... ? __base : from(__base))`, see desugar.ts:2646).
- **pg dialect for SQL, not sqlite.** `knex({client:'pg'})` formats SQL with
  zero native deps; `toSQL()` never touches a connection. sqlite `:memory:`
  would need `sqlite3`/`better-sqlite3` WASM in the browser — heavier and
  unnecessary since we never execute SQL, only display it.
- **IDB plan via pure analysis.** `extractKeyRange`/`describePlan` in
  `packages/idb/src/keyrange.ts` are pure functions over the parsed
  predicate — no IndexedDB needed. Show `index → keyrange` + residual-filter
  note as a collapsible 4th tab.

## Risks / Trade-offs

- [knex browser bundle pulls node-isms] → Mitigation: dynamic import scoped
  to the route; task 0 spikes `vite build` with the knex import and falls
  back to a minimal stub query-builder (`whereRaw`/`select`/`toSQL` surface,
  `engine.ts` types it `(query:any)=>any`) if the bundle fails.
- [User JS eval is arbitrary code] → Mitigation: runs in the visitor's own
  browser only, no server, no persistence; same trust level as devtools.
  Wrap eval in try/catch with friendly error tab.
- [CodeMirror adds first client JS weight to docs-site] → Mitigation: route
  chunk only; rest of site keeps static-HTML behavior.

## Migration Plan

Additive route + nav link; no existing pages change. Rollback = delete route.
`packages/*` untouched, so no versioning/migration concerns.

## Open Questions

- Sample dataset: reuse `packages/knex/tests/parity-fixture.ts` rows
  (insertion-order mirrors) or a smaller hand-written set? (Deferrable —
  does not change approach; default to the parity fixture for cross-page
  consistency.)
