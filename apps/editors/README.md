# @linq.ts/lq-editors (private — never on npm)

Editor support for `lq` templates: a VSCode extension (`linq-ts.lq` on the
Marketplace / OpenVSX) that ships TextMate colouring + TS Server diagnostics
in one VSIX. Distributed via editor channels only.

## Layout

- `src/index.ts` — TypeScript Server plugin factory (`export default init`
  with `create(info)` proxying `getSemanticDiagnostics`, `getQuickInfoAtPosition`,
  `getCompletionsAtPosition`, and `getCompletionEntryDetails` with native
  method binding and full argument forwarding. Diagnostics map to original
  token/expression/clause ranges (template fallback only when unlocatable).
  Hover shows the row type for a range variable (`u: User`) and the property
  type for a direct member (`u.age: number`), highlighting the hovered token.
  Completion offers members after `u.` or a partial name (`u.na`), replacing
  only the identifier prefix; details show member types. LQ owns only
  recognized range-variable/direct-member positions in supported scopes —
  interpolations, quoted literals, ordinary code, unsupported read scopes
  (join/group/continuation), deeper chains (`u.a.b`), and unknown types
  delegate to native TypeScript. Tag resolution:
  `tsconfig.json` plugin entry `tagName` > VSCode `lq.tagName` (forwarded via
  `onConfigurationChanged`) > `"lq"`.
- `src/extension.ts` — VSCode extension host entry: a
  `DocumentSemanticTokensProvider` that colours the configured tag inside
  TS/TSX/JS by re-scanning with `findLqTemplates(source, tag)`. Bundled by
  `emit:vscode` to `generated/vscode-lq/dist/extension.js` (CJS-in-`.js` for
  vsce's entrypoint check; keep the semantic-tokens legend at
  `tokenTypes: ['keyword', 'variable']` so `computeSemanticTokens` indices
  stay aligned).
- `src/typecheck.ts` — shared editor scope + type analysis (`analyzeTemplate`):
  single-`from` reads plus write templates (`update`/`delete` target variable,
  source-driven `insert` insertion-source variable, both variables of
  source-driven update/delete). Visible bindings, interpolation exclusions,
  original clause spans, and lazy row/member type resolution feed diagnostics,
  hover, and completion alike. Shared unknown-member / type-mismatch
  diagnostics reuse the runtime error-string shape with real original spans
  (unknown-member squiggles cover only the property, e.g. `nam` in `u.nam`;
  comparison mismatches cover the comparison); unresolvable (dynamic-source)
  placeholders degrade to the syntax-only path so runtime stays authoritative.
  Selected patch/insert property checks reuse the same member checking when the
  target/source type is known (unknown fields on *known* types diagnose;
  dynamic shapes stay silent). Failures are isolated per template; analysis
  runs against the current snapshot/program with no stale cross-request caches.
- `scripts/emit-vscode.ts` — single writer for `generated/vscode-lq/`:
  `package.json` manifest, `lq.tmLanguage.json`, `lq.injection.tmLanguage.json`
  (`injectTo: source.ts/tsx/js`, default tag), `language-configuration.json`,
  plus the esbuild-bundled `dist/extension.js` and self-contained CommonJS
  TS Server plugin at `node_modules/lq-editors/index.js`. All stamped with `LQ_VERSION`.
- `scripts/check-grammars.ts` — CI freshness gate (`pnpm check:grammars`):
  diffs the standalone grammar + manifest + injection grammar + language
  config + extension bundle.

## Workflows

```sh
# regenerate + verify the packed extension dir
pnpm --filter @linq.ts/lq-editors emit:vscode
pnpm check:grammars

# F5: `.vscode/launch.json` → "F5: LQ Extension Host" opens
# apps/editors/generated/vscode-lq in an Extension Development Host.
# Verify: Developer: Inspect Editor Tokens and Scopes shows
# keyword.clause.lq / variable.other.placeholder.lq; set
# "lq.tagName": "linq" in the test workspace to check custom tags.

# pack + install dry-run (vsix lands in gitignored `dist/`)
pnpm --filter @linq.ts/lq-editors pack:vsix
code --install-extension apps/editors/dist/linq-ts.vsix
# expect: no missing-main/languages/grammar-path errors; Marketplace page
# renders as linq-ts.lq with colouring + diagnostics live.
```

The diagnostics service runs inside VSCode's built-in TypeScript Server; there
is no separate language-server process. After reinstalling a VSIX, run
**Developer: Reload Window**, then **TypeScript: Restart TS Server**. With
`typescript.tsserver.log` set to `verbose`, **TypeScript: Open TS Server Log**
should show `lq-editors` loading. The TypeScript output channel alone does not
show plugin activation.

The VSIX emitter resolves the LQ plugin and grammar entrypoints directly from
workspace source, so packing includes scanner fixes without a separate LQ build.
`tests/packaged.test.ts` exercises both bundled scanner consumers, and
`tests/textmate.test.ts` runs the emitted injection with VSCode's TypeScript
grammar and TextMate/Oniguruma engines. Set `LQ_TEST_EXTENSION_DIR` to an extracted
VSIX's `extension/` directory to run those checks against the archive itself.
## Hover and completion (supported scopes and limits)

Hover (`u: User`, `u.age: number`) and member completion (`u.` / `u.na`)
work in the same scopes as type diagnostics:

- single-`from` reads (`from u in ${users} where u.age > 18 select u`);
- `update`/`delete` targets and both variables of source-driven
  update/delete (`on`/`equals` keys included);
- source-driven `insert` insertion-source variables.

```ts
// hover `u` -> `u: User`; hover `age` in `u.age` -> `u.age: number`
const q = lq`from u in ${users} where u.age > 18 select u`
// completions after `u.` list `name`, `age`; typing `u.na` filters to `name`
// and replaces only `na`, leaving `u.` and surrounding text intact.
```

Limits (by design, all delegate to native TypeScript):

- `${...}` interpolations and ordinary code outside templates;
- quoted literals (`'Finance'` never completes LQ members);
- unsupported read scopes (join/group/continuation) and deeper member
  chains (`u.a.b` highlights nothing LQ);
- unresolvable (dynamic) sources — syntax diagnostics stay authoritative;
- templates under a non-configured tag (default `lq`, `tsconfig` entry
  `tagName` > VSCode `lq.tagName`); unsaved edits are reflected because
  analysis reads the current snapshot/program per request.
