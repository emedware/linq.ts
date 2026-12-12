# lq-packaging Specification

## Purpose

`npm install` pulls only the query library; the single editor product and future
deployed apps live under `apps/`, so library consumers never download
language-server, grammar tooling, or app code.

## Requirements

### Requirement: npm ships lq only

The system SHALL publish `@linq.ts/lq` (runtime `.`, `./plugin`, `./grammars`) on
npm, and SHALL NOT publish editor surplus on npm: `packages/lq-ls` moves to
`apps/editors` as `@linq.ts/lq-editors` (`"private": true`: TS Server plugin + LSP
wrapper + grammar emit + generated VSCode artifact, moved out of
`packages/lq/generated`) and distributes via VS Marketplace / OpenVSX / direct
download (Marketplace id `emedware.vscode-lq`). `core` and `lq` SHALL NOT depend on the
editor package.

#### Scenario: Library install pulls no editor code
- **WHEN** installing `@linq.ts/lq` from npm in a fresh project
- **THEN** no language-server, `typescript`, or VSCode-artifact files are installed.

#### Scenario: Editor artifact stamped from lq
- **WHEN** the emit script runs
- **THEN** the editor package artifact carries the `lq` version and CI fails while
  it is stale.

### Requirement: Folder equals distribution channel

The system SHALL organize top-level folders by distribution channel with workspace
globs `packages/*` (npm libraries; non-private ones publish) + `apps/*`
(non-npm products, always `"private": true`: the `lq` editor product plus future
deployed apps consuming `@linq.ts/*` via `workspace:*`). Only non-private
`packages/*` may publish to npm; everything under `apps/*` must be
`"private": true` (CI-enforced).

#### Scenario: Publish fence
- **WHEN** CI checks package visibility
- **THEN** any non-`"private": true` package outside `packages/*` fails the check,
  and `pnpm -r build` still covers both trees.

### Requirement: VSIX layout and test contract

The system SHALL define the VSIX layout as `package.json` (languages + grammars + typescriptServerPlugins + configuration for `lq.tagName` + main) with `lq.tmLanguage.json`, `lq.injection.tmLanguage.json`, `language-configuration.json`, and `dist/index.js` (plugin factory), plus an Extension Host launch config and a `vsce package` path.

#### Scenario: Publish fence still holds
- **WHEN** CI checks package visibility
- **THEN** `apps/editors` remains `"private": true` and `@linq.ts/lq` installs with no editor, `typescript`, or VSCode-artifact files.
