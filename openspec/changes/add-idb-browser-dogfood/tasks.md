# Tasks

## 1. Packed native browser fixture

- [ ] 1.1 Add workspace-excluded fixtures/idb-browser with Vite/TypeScript, isolated tarball installation and refresh/build/dev commands; verify clean refresh builds without workspace aliases or a runtime IndexedDB polyfill.
- [ ] 1.2 Add the declared inventory schema, deterministic seed and same-store initialization marker with fixture-only reset; verify reload does not duplicate seeds and delete-all stays empty.
- [x] 1.3 Add shared Playwright Chromium tooling (scripts/browser/harness.mjs: launchIsolatedBrowser + serveStaticStrict, zero npm deps) targeting production preview with strict port and isolated contexts; verify browser startup, native Chromium use, cleanup and clear missing-browser setup failure. Landed first as the shared harness so dual-path 3.3 can build on it now; fixture-local IDB assertions (inventory CRUD/persistence) remain for the fixture tasks (2.x-4.1).
- [ ] 1.4 Document local setup, browser installation, reserved marker and reset semantics in the fixture README; verify the documented clean-machine commands.

## 2. Query and mutation controls

- [ ] 2.1 Add category and client-fallback filters, quantity/ID sorting, paging and category group summaries over the active filtered dataset; add browser assertions for expected rows/counts, page reset and empty states.
- [ ] 2.2 Add validated insert/update/delete forms through provider writes, awaited success feedback and visible errors; add browser checks for affected rows, duplicate-key rejection and unchanged state on rejected insert.
- [ ] 2.3 Add production-browser checks preserving one context across insert/update/delete reloads, delete-all reload and explicit reset; verify persistence and marker exclusion with exact row/count expectations.
- [ ] 2.4 Add a concise user walkthrough and expected seed outcomes to the fixture README; verify the walkthrough against the production build.

## 3. Release and documentation integration

- [ ] 3.1 Add a root browser-check command and register fresh fixture build plus native browser checks as required verify:release stages when available; verify failed browser assertions propagate a nonzero release exit.
- [ ] 3.2 Add apps/docs-site IDB example/setup guidance and a runnable-fixture link, documenting Chromium coverage, native storage and private-package status; verify links and commands.

## 4. Final integration verification

- [ ] 4.1 Run clean refresh and two consecutive production-browser check runs; verify independent state, deterministic query output, persistent CRUD, empty-database reload, reset and error behavior.
- [ ] 4.2 Run pnpm test, pnpm typecheck, pnpm check and npx biome check .; verify the existing fake-indexeddb suite and publication isolation remain intact.
- [ ] 4.3 Run integrated release verification when available and review apps/docs-site for any remaining changed behavior or commands; update mismatches and verify documented prerequisites.

