# Design

## Context

See proposal.md for motivation. Root tests load TypeScript sources through tsx. The existing lq-sync and Sheets fixtures are workspace-excluded tarball consumers; their refresh scripts rebuild, pack and reinstall. Root check covers imports, publication fencing and generated grammars, but does not orchestrate all verification. Only core and lq are publishable.

## Goals / Non-Goals

**Goals:** Validate shipped files and declarations without workspace leakage, and expose one deterministic local release command.
**Non-Goals:** Publishing packages, adding providers, live OAuth automation, broad platform certification or changing query semantics.

## Decisions

- Add fixtures/consumer-smoke with fixture-local package/workspace isolation, following lq-sync. Install all local dependencies via fresh tarballs with explicit transitive overrides; verify resolved real paths stay inside the fixture. A workspace app was rejected because it could hide packaging defects.
- Generate an export inventory from the packed package manifests. Load every declared import/require target, including side-effect feature modules, in isolated processes where necessary. Test metadata exports as data. Use a tool-enabled profile for plugin exports and a separate minimal runtime install without optional peers. Do not equate root-module loading with complete export coverage.
- Compile representative typed ESM and CJS consumers with NodeNext and an ESM consumer with Bundler resolution. Cover sync roots, a feature plugin, provider-facing exports, lq runtime and plugin configuration; no source aliases or skipLibCheck masking declaration errors. Keep the existing advertised export contract; repair demonstrated defects without adding unrelated compatibility promises.
- Make executable core/lq quickstarts the source of documentation snippets, or add exact snippet drift assertions. Include runtime lq and a real bundler transform, asserting outputs rather than generated code alone. Private-provider documentation stays outside the public consumer scope.
- Add pnpm verify:release as a non-mutating orchestrator: build, typecheck, tests, Biome check, existing gates, fresh consumer check, lq-sync refresh/assertions and Sheets build refresh. Required failures propagate. Live Sheets execution remains separately documented. Do not silently skip required stages based on environment variables.
- Implement this change first. The parity and browser changes subsequently register their commands as required release stages; until those changes land they are explicitly outside this command's implemented coverage. This avoids conditional file-existence checks masking missing integrations.

## Risks / Trade-offs

- [Dependency resolution leaks to registry/workspace] → Pin all local packed dependencies and verify resolution paths after installation.
- [Repeated packing adds latency] → Start with reliable existing refresh scripts; optimize shared packing only after correctness.
- [Existing quickstarts or declarations are stale] → Fix demonstrated consumer defects and document any material compatibility decision before expanding scope.
- [Native SQLite or docs build prerequisites] → Document existing tool prerequisites; fail clearly instead of reporting partial release success.

## Migration Plan

Add fixture and command without changing existing scripts. Run the new command from a clean fixture install. Rollback removes the new entry point and fixture; no user data or API migration is required.

