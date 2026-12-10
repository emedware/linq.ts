# Design

## Context

See proposal.md for motivation. packages/idb tests install fake-indexeddb globally, so they do not prove native browser lifecycle behavior. IndexedDbStore exposes deferred reads, per-store writes and declared versioned schemas. Multi-store atomic writes are explicitly unsupported. Fixtures are intentionally outside workspace globs and can pack private packages for local consumption.

## Goals / Non-Goals

**Goals:** A small readable native-browser consumer, reliable reload persistence and reproducible production-build checks.
**Non-Goals:** Production inventory software, sync services, authentication, deployment, full browser certification or new IDB provider features.

## Decisions

- Add fixtures/idb-browser using Vite, TypeScript and plain DOM controls, consistent with the lightweight Sheets fixture. A framework app adds setup without improving the provider example. Refresh rebuilds and packs core/idb, installs local tarballs with transitive overrides, typechecks and builds. Leave workspace globs and the publish fence unchanged.
- Use one inventory object store with explicit numeric ID, name, category and integer quantity; declare a category index. Keep a fixture-owned initialization marker in the same store using a discriminated record kind and reserved key, filtering it out of inventory queries. This avoids reseeding after delete-all without requiring unsupported multi-store atomicity. Reset deletes only fixture rows/marker and reseeds through provider writes.
- Seed a fixed small dataset large enough for two pages, duplicate quantities and multiple categories. Use indexed category equality for a pushdown-shaped example and a non-indexed quantity/name filter for client fallback; the app makes no internal request-count promises. Sort by quantity then ID, reset page on filter changes, and compute group summaries with provider grouping over the active filtered dataset before paging.
- All displayed mutations use provider writes. Validate numeric input before execution, await completion before reporting success, show errors beside the form and refresh rows/summaries after committed writes. Keep the initialization marker inaccessible to ordinary inventory CRUD. Seed initialization finishes before controls are enabled.
- Add fixture-local Playwright tests with Chromium, targeting Vite preview of the production build on a fixed strict port. Use native IndexedDB without polyfills and one isolated browser context per test. Preserve context across reload persistence assertions; include delete-all reload, reset and duplicate-key failure. Use condition-based assertions instead of sleeps, clean up browser/server resources, and report actionable missing-browser instructions.
- Provide refresh, dev, build and test:browser commands plus a root entry point. Register the browser refresh/check in verify:release if that change is present; otherwise document the pending integration. Chromium is the first-release gate; Firefox/WebKit can be added later without implying current coverage.
- Add docs-site guidance linking the runnable fixture, prerequisites, reset semantics and private-package status. Do not fold the demo into the deployed docs app or bundle a polyfill.

## Risks / Trade-offs

- [Initialization marker leaks into results] → Central inventory-root filter and explicit seed/count assertions across reload/reset.
- [Browser state contaminates tests] → Fresh contexts and fixture-specific database name; test reset affects only this database.
- [Browser installation increases setup cost] → Explicit install command and nonzero prerequisite failures.
- [One browser misses engine differences] → State Chromium-only coverage clearly; retain fake-indexeddb unit tests for fast breadth.

## Migration Plan

Add the isolated fixture and browser tooling without changing provider APIs. Run refresh and two consecutive browser checks, then wire release verification and docs. Rollback removes the fixture and command registrations; optional manual database deletion affects fixture data only.

