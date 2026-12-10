# Tasks

## 1. Isolated consumer

- [ ] 1.1 Add fixtures/consumer-smoke package configuration, fixture-local isolation and refresh script with packed core/lq dependencies; verify clean install resolves every local package inside the fixture and leaves workspace globs unchanged.
- [ ] 1.2 Add manifest-driven advertised export checks for ESM/CJS and metadata, using isolated processes for side-effect modules; verify every declared condition is covered and a missing packed target fails by name.
- [ ] 1.3 Add representative NodeNext ESM/CJS and Bundler type consumers without path mappings or skipLibCheck; verify all typecheck against packed declarations.
- [ ] 1.4 Add separate minimal-runtime and plugin-enabled install checks; verify runtime lq succeeds without optional tooling and real plugin compilation succeeds with documented peers.
- [ ] 1.5 Document refresh, resolution modes and fixture prerequisites in the fixture README; verify commands work from a clean fixture directory.

## 2. Executable quickstarts

- [ ] 2.1 Execute public core/lq quickstarts and runtime/compiled query examples against tarballs with fixed expected output; verify the compiled case passes through an actual bundler plugin.
- [ ] 2.2 Share documentation snippets with executable examples or add exact drift assertions; update root/package quickstarts and relevant apps/docs-site installation/plugin guidance, verifying snippet checks catch a deliberate stale example.

## 3. Release orchestration

- [ ] 3.1 Add pnpm verify:release to run build, typecheck, tests, non-mutating Biome, existing checks, consumer refresh, lq-sync assertions and Sheets fixture build; verify a complete credential-free run and required-stage failure propagation.
- [ ] 3.3 Integrate the dual-path skill/example checks (collection-recipes, data-store-queries, apps/docs-site check:docs + clean-tarball verification) into the packed-consumer fixture and verify:release as required stages; verify checks run once integrated and document their prerequisites and coverage. (Moved here from `add-dual-path-consumer-guides` 5.2 — that change provides the standalone clean-tarball path; this change owns the fixture integration.)

- [ ] 3.2 Document the exact included stages, tool prerequisites and separate live Sheets checklist in README and apps/docs-site; verify parity/browser stages are described as pending until their changes register required commands, with no silent skip mechanism.

## 4. Final integration verification

- [ ] 4.1 Run pnpm test, pnpm typecheck and pnpm check after the full fixture refresh; verify no source-resolution or publication-fence regression.
- [ ] 4.2 Run npx biome check . without writes and pnpm verify:release; verify failures are actionable and no credentials are required for local checks.
- [ ] 4.3 Review apps/docs-site against delivered commands and compatibility behavior, updating any remaining mismatches; verify all documented commands and example links are accurate.

