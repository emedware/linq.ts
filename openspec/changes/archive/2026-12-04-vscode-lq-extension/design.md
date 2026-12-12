# Design

## Context

See proposal.md - Why. Current state: `apps/editors/src/index.ts` exports a plain `{ name, diagnosticsFor }` object (not a `ts.server.PluginCreateInfo` factory); `generated/vscode-lq/package.json` is a grammar fragment with no `languages`/`main`/`engines`; no injection grammar for templates inside TS; `.vscode/launch.json` only debugs mocha. Single source of truth stays `packages/lq/src/grammar-def.ts` into `grammars.ts#getTextMateGrammar()`; the template scanner lives in `packages/lq/src/plugin.ts` (`findLqTemplates`/`validateSource`, currently hard-coded to `lq`).

## Goals / Non-Goals

**Goals:**

- One `emedware.vscode-lq` VSIX from `apps/editors` giving colouring + tsserver diagnostics, `F5`-testable and `vsce`-packable.
- Tag name configurable (default `"lq"`), honoured identically by colouring and diagnostics.
- Zero change to runtime/provider/build-plugin behaviour; zero editor code in `@linq.ts/lq` npm output.

**Non-Goals:**

- Standalone LSP server / `vscode-languageclient` (deferred to the LSP-wrapper follow-up).
- Member completion/hover (owned by `lq-editor-completion`).
- Monarch / Tree-sitter editor outputs beyond what exists.

## Decisions

- **TS Server plugin, not LSP, for VSCode.** VSCode already runs tsserver; a `typescriptServerPlugins` contribution loads `dist/index.js` in-process. Alternative (own LSP + languageclient) rejected: extra process, stdio plumbing, duplicate program analysis for diagnostics-only scope.
- **Proxy `getSemanticDiagnostics`, keep `diagnosticsFor()` pure with a tag param.** The factory `create(info)` wraps `info.languageService`; `findLqTemplates(source, tag)` / `validateSource(source, id, tag)` gain an optional `tag = "lq"` (back-compatible). Alternative (reimplement scanning in editors) rejected: would break verbatim-string parity.
- **Config resolution order: tsconfig plugin entry > VSCode setting > default.** VSCode `lq.tagName` (user/workspace) is forwarded to tsserver via `onConfigurationChanged`/`configurePlugin`; a per-project `compilerOptions.plugins: [{ name, tagName }]` entry wins so repos pin their DSL spelling. Alternative (VSCode setting only) rejected: cannot pin per-repo in multi-root workspaces.
- **Colouring for a dynamic tag = static injection for `lq` + semantic tokens for custom tags.** TextMate JSON is static, so the emitted injection grammar covers the default `lq` tag; the extension host also registers a `DocumentSemanticTokensProvider` (legend `keyword.clause.lq`, `variable.other.placeholder.lq`) that re-scans with the configured tag. Whichever tag is set, exactly one path colours it. Alternative (regenerate grammar on setting change) rejected: requires reload and fights the checked-in-artifact rule.
- **Emit the full manifest; never hand-edit `generated/`.** `scripts/emit-vscode.ts` writes `package.json` (`languages` with `.lq`, both grammars, `typescriptServerPlugins` with `enableForWorkspaceTypeScriptVersions`, `configuration` for `lq.tagName` default `"lq"`, `main: ./dist/index.js`), `lq.tmLanguage.json`, new `lq.injection.tmLanguage.json` (`injectTo: source.ts/tsx/js`), and `language-configuration.json`. CI `check:grammars` diffs all of them. Alternative (hand-maintained manifest) rejected: drifts from `LQ_VERSION`.
- **Ship injection + standalone grammars.** Standalone `source.lq` for `.lq` scratch files; injection (+ semantic provider for custom tags) for the real template-in-TS path. Alternative (`.lq` files only) rejected: nobody writes queries outside TS.

## Risks / Trade-offs

- [Stale tsserver plugin cache] -> Mitigation: docs call out `TypeScript: Restart TS Server` after install/update; bump plugin `name` only on breaking change.
- [Injection selector over/under-matching] -> Mitigation: verify with `Inspect Editor Tokens and Scopes` on nested placeholders + escaped backticks; fixture test in `packages/lq/tests`.
- [Two colouring paths diverge] -> Mitigation: both derive ranges from the same `findLqTemplates(source, tag)` + `grammar-def.ts` keyword lists; snapshot test asserts identical scopes for default and custom tags.
- [`enableForWorkspaceTypeScriptVersions` mismatch] -> Mitigation: set `engines.vscode >=1.85` and test against workspace TS 5.x in Extension Host.

## Migration Plan

- Land behind no flag; `generated/` diff is additive; default tag `"lq"` keeps every existing template working with no config. Rollback: revert `apps/editors` + `generated/vscode-lq` to prior commit; `@linq.ts/lq` consumers unaffected.
- Publish: `vsce package` -> upload to Marketplace + OpenVSX as `emedware.vscode-lq`; no npm publish of `apps/editors`.

## Open Questions

- None blocking; icon/README gallery copy can follow in the publish change.
