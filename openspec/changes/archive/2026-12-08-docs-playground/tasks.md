# Tasks

- [x] Spike: `vite build` the docs-site with a dynamic `knex({client:'pg'})` +
  `@linq.ts/lq/plugin` import in a scratch route; record bundle delta. If knex
  fails to bundle, decide stub-builder fallback before continuing.
- [x] Add `@codemirror/*` deps (state/view/lang-javascript/stream-language)
  to `apps/docs-site`; build the lq `StreamLanguage` from
  `expressionRules()` (order-preserving conversion, one test asserting each
  rule name maps to a token).
- [x] New `src/routes/playground/+page.svelte` island: two CodeMirror panes
  (dynamic import behind `typeof window`/`onMount`), sample-query dropdown,
  `lq → JS+SQL` / `JS → SQL` buttons, output tabs
  (JS / SQL+bindings / Rows / IDB plan), inline `LqSyntaxError` display.
- [x] Implement the `table(name)` dual scope: knex `KnexStore.from(name)` for
  SQL, `mem.from(sampleRows[name])` for rows; bare-identifier source rewrite
  via `splitFromFragment`/`splitJoinFragment`; sample dataset (default: knex
  parity-fixture rows).
- [x] Wire IDB plan tab via `extractKeyRange`/`describePlan` (pure, no IDB);
  add nav entry under LQ DSL in `+route.svelte`; run `swelte check`,
  `highlight` (if snippets added), and biome; verify SSR renders the shell
  without executing playground code.
