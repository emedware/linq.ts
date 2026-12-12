# Tasks

## 1. Configurable tag in core scanner

- [x] 1.1 Add optional `tag = "lq"` param to `findLqTemplates`/`validateSource` in `packages/lq/src/plugin.ts` (back-compatible default) and verify existing `lq` tests plus a new `linq`-tag fixture pass.
- [x] 1.2 Convert `apps/editors/src/index.ts` to a TS Server plugin factory (`export default init` + `create(info)` proxying `getSemanticDiagnostics` via tagged `validateSource`/`findLqTemplates`) with resolution order tsconfig plugin entry > `lq.tagName` via `onConfigurationChanged` > `"lq"`, and verify `pnpm --filter @linq.ts/lq-editors test` passes.
- [x] 1.3 Map template offsets to `ts.Diagnostic` ranges for the resolved tag and verify a typo fixture yields one diagnostic under the configured tag and none under the other tag.

## 2. Grammar emit with tag config

- [x] 2.1 Extend `apps/editors/scripts/emit-vscode.ts` to write the full manifest (`languages` for `.lq`, standalone + injection grammars, `typescriptServerPlugins`, `configuration` for `lq.tagName` default `"lq"`, `main`, `engines`) plus `language-configuration.json` stamped with `LQ_VERSION`, and verify `emit:vscode` output installs locally.
- [x] 2.2 Add `lq.injection.tmLanguage.json` (`injectTo: source.ts/tsx/js`) for the default tag plus a `DocumentSemanticTokensProvider` for the configured tag, and verify `Inspect Editor Tokens` shows `keyword.clause.lq` for default and custom tags in TS fixtures.
- [x] 2.3 Extend `check:grammars` to diff manifest + both grammars + language config and verify it fails on a stale artifact (red, then green after `emit:vscode`).

## 3. Launch, pack, parity

- [x] 3.1 Add Extension Host launch config to `.vscode/launch.json` (`type: extensionHost`, `extensionDevelopmentPath: generated/vscode-lq`) and verify `F5` opens the host with colouring + diagnostics live, including a workspace that sets `lq.tagName: "linq"`.
- [x] 3.2 Add `vsce package` dry-run docs/command and verify `code --install-extension` of the packed `.vsix` shows no missing-manifest errors and Marketplace metadata (`emedware.vscode-lq`) renders.
- [x] 3.3 Add grammar/parity fixture test (`where u.where > 0` colours only the clause; `parser.ts` splits the same boundary; custom-tag fixture colours/diagnoses identically) and verify `pnpm check:grammars && pnpm test` green.
