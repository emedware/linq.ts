# vscode-lq-extension Specification

## Purpose

Defines the single-VSIX product that lets users test lq colouring and diagnostics in VSCode before publishing, with a configurable template tag name.

## Requirements

### Requirement: Single extension ships colouring and diagnostics

The system SHALL ship one VSCode extension (Marketplace id `emedware.vscode-lq`) from `apps/editors` that contributes TextMate colouring and TS Server diagnostics together, with no separate LSP process required for VSCode.

#### Scenario: Install one VSIX and get both
- **WHEN** the user installs the `emedware.vscode-lq` VSIX in VSCode
- **THEN** `.lq` files are coloured, tag templates inside TS files are coloured, and template errors appear as diagnostics.

### Requirement: Configurable template tag name

The system SHALL read the template tag name from the `lq.tagName` setting (user or workspace scope, default `"lq"`), honour it in colouring and diagnostics alike, and let a `tsconfig.json` plugin entry override it per project.

#### Scenario: Default tag works with no config
- **WHEN** no `lq.tagName` is set and a file contains backtick templates tagged `lq`
- **THEN** colouring and diagnostics apply to those templates.

#### Scenario: Workspace renames tag to linq
- **WHEN** workspace settings set `lq.tagName` to `"linq"` and a file contains backtick templates tagged `linq`
- **THEN** colouring and diagnostics apply to the `linq` templates and `lq`-tagged templates in the same file are ignored.

#### Scenario: Project pins tag via tsconfig
- **WHEN** `tsconfig.json` sets the plugin entry tag to `"linq"` while the VSCode setting is `"lq"`
- **THEN** diagnostics in that project honour `"linq"`.

### Requirement: Extension is launchable and packable

The system SHALL provide an Extension Host launch path (`F5`) for the extension and a `vsce package` path producing an installable `.vsix`.

#### Scenario: F5 test before publish
- **WHEN** the developer presses `F5` with the extension launch config
- **THEN** an Extension Development Host opens with the local extension loaded and `Developer: Inspect Editor Tokens and Scopes` shows `keyword.clause.lq` / `variable.other.placeholder.lq` scopes.

#### Scenario: Pack dry-run
- **WHEN** the developer runs `vsce package`
- **THEN** a `.vsix` is produced that installs via `code --install-extension` with no missing `main`, `languages`, or grammar `path` errors.
