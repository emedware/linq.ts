# Proposal

## Why

Workspace tests can hide missing exports, declarations, or packaged files. The first release needs a repeatable check of what an external consumer actually installs.

## What Changes

- Add a workspace-excluded tarball consumer fixture covering public core and lq entry points, ESM/CommonJS, and TypeScript NodeNext/Bundler resolution.
- Execute documented quickstarts and runtime/compiled lq from installed artifacts.
- Provide one credential-free release verification command that includes existing gates and fixture assertions; keep live Sheets checks explicitly separate.

## Capabilities

### New Capabilities

- `packed-consumer-release-checks`: Add a workspace-excluded tarball consumer fixture covering public core and lq entry points, ESM/CommonJS, and TypeScript NodeNext/Bundler resolution.

### Modified Capabilities

None. Existing behavior contracts remain unchanged; these capabilities define externally runnable verification and dogfood workflows.

## Impact

fixtures/consumer-smoke, scripts, root package scripts, quickstarts, and release documentation. Reuse fixtures/lq-sync and Sheets build checks. No change to the publish allow-list or provider APIs.

