# Proposal

## Why

`lq` templates are invisible in the editor: the checked-in `generated/vscode-lq/` artifact is a grammar fragment (no `languages`, no `main`, no `engines`), and `apps/editors/src/index.ts` exports `{ name, diagnosticsFor }` instead of a real TS Server plugin factory. Users cannot `F5`-test colouring or diagnostics before `vsce publish`. Teams also alias the tag (`import { lq as linq }`), so a hard-coded `lq` scanner/grammar would miss their templates.

## What Changes

- Ship one VSCode extension (`Marketplace id emedware.vscode-lq`) from `apps/editors` that provides both:
  - TextMate colouring for `.lq` files + injected `<tag>...` templates inside TS/TSX/JS, generated from `grammar-def.ts` via `emit:vscode`.
  - TS Server diagnostics via `contributes.typescriptServerPlugins` (no separate LSP process), proxying `getSemanticDiagnostics` and mapping `validateSource()` errors to template ranges.
- Tag name is configurable per user/workspace (VSCode setting `lq.tagName`, default `"lq"`), honoured by colouring **and** diagnostics; `tsconfig.json` plugin entry (`compilerOptions.plugins`) overrides for per-project pinning.
- Make the extension `F5`-launchable (`Extension Development Host`) and `vsce`-packable.
- Keep `@linq.ts/lq` npm-clean (runtime `.` / `./plugin` / `./grammars` only); keep `apps/editors` `"private": true`.

## Capabilities

### New Capabilities

- `vscode-lq-extension`: single-VSIX product combining colouring + TS Server diagnostics, its launch/test/pack contract, including the `lq.tagName` configuration contract.

### Modified Capabilities

- `lq-grammars`: add injection grammar for `<tag>` templates inside TS/TSX/JS alongside the standalone `.lq` grammar; injection honours the configured tag.
- `lq-language-server`: define the TS Server plugin factory shape (`create(info)` proxying diagnostics) instead of the current plain object; factory honours the configured tag.
- `lq-packaging`: define the VSIX layout (`languages` + `grammars` + `typescriptServerPlugins` + `main` + `configuration`) and that `generated/vscode-lq` becomes a launchable/packable extension.

## Impact

- `apps/editors`: `src/index.ts` (plugin factory + tag param), `scripts/emit-vscode.ts` (emit full `package.json` + injection grammar + `language-configuration.json` + `configuration` contribution), `generated/vscode-lq/` (now a real extension dir), `.vscode/launch.json` (Extension Host config).
- `packages/lq/src/plugin.ts` (`findLqTemplates`/`validateSource` gain optional tag param, default `"lq"` - back-compatible), `grammar-def.ts` / `grammars.ts`: unchanged source of truth for keywords; only scanner/emit output grows.
- No provider / desugar behaviour change; no new npm deps shipped in `@linq.ts/lq`.
