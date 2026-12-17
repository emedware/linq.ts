# Tasks

## Durable execution prerequisite

- [x] 0.2 Integrate [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) after add-durable-client-batches. Use the cache journal supplied by add-durable-client-batches. Keep whole-batch terminal receipts alongside per-insert creation receipts, with accepted mutations and receipts in the same Sheets batch. The shared coordinator owns receipt lookup and replay validity, avoiding duplicate receipt authorities. Verify closed-browser recovery, concurrent duplicate dispatch, incompatible ID reuse, receipt expiry, and atomic acknowledgement where applicable. Update docs-site and retain explicit recovery-required outcomes.

## 0. Entry-point separation

- [x] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Dependencies and capability contracts

- [x] 1.1 Integrate add-sheets-write-coordination's server scope and atomic batch seam. Verify CRUD, pull, and push share one authority and that cache initialization rejects missing coordinator support.
- [x] 1.2 Add consistency-scope and pull/push/pagination discovery fields, reconciling with add-mongodb-cache-adapter if landed. Add explicit browser-cache acceptance of participating-app consistency. Verify legacy transport behavior and that unacknowledged Sheets pushes reject. Document the external-human-edit boundary.
- [x] 1.3 Add optional google-sheets/cache client exports, google-sheets/cache-server implementation exports, and injected authenticated transport. Verify ESM/CJS/types, packed resources, no default-bundle dependency, and direct push/pull use without remote LINQ roots.

## 2. Durable observation state

- [x] 2.1 Implement idempotent native-table setup and reserved companion-sheet schema. Validate keys, references, codecs, formulas, namespace, and ownership markers. Verify existing tables, repeated setup, duplicate identities, damaged state, and preservation of business columns and neighboring tables. Document setup and migration.
- [x] 2.2 Implement locked full scans and atomic observation-state publication. Verify raw/human-style changes, deleted rows, formula effective values, unchanged rows, restart persistence, and monotonic cursor boundaries.
- [x] 2.3 Implement full/incremental pulls and retained immutable paginated snapshots. Verify multiple tables, concurrent coordinated writes between pages, token expiry, interrupted pagination, and reset-required outcomes. Document scan cost and resource limits.

## 3. Conditional batches and retries

- [x] 3.1 Implement scan-before-push validation, pre-push change responses, desired-field equality, absent-delete no-ops, and whole-batch conflict refusal. Verify competing application writes and zero business mutations when any member conflicts.
- [x] 3.2 Implement one-native-batch accepted writes with observed state and receipts. Verify native-table append coordinates and metadata association, logical deletes, schema/formula preflights, resource-limit rejection, and all-or-nothing native failure. Document indeterminate post-commit result-capture errors.
- [x] 3.3 Implement optional positive numeric allocation, negative-key/FK remapping, and supplied-key inserts. Verify parent/child batches, unsupported cycles, keys introduced externally, and atomic counter/receipt/business changes.
- [x] 3.4 Implement creationRequestId fingerprint lookup and retry outcomes. Verify lost acknowledgement, concurrent duplicate submissions, incompatible payload reuse, delete-after-insert retries, and receipt expiry requiring explicit reconciliation.
- [x] 3.5 Connect coordinated ordinary CRUD to the same observation/commit pipeline after cache setup. Verify CRUD-versus-push conflicts, preparation of externally added rows, no nested locks, and actual returning/formula observations. (Implemented as: CRUD commits under the shared coordinator lock without publishing observed state; the next cache scan observes it and push boundary-validation detects it. Direct publication from the CRUD path was descoped in review — see design "Push and ordinary CRUD share tracking" amendment.)

## 4. Recovery, authorization, and maintenance

- [x] 4.1 Implement namespace/POV authorization and schema/visibility generation scoping. Verify foreign cursor rejection, unauthorized access, permission-generation reset, and formula/schema changes during scans. Document host authentication integration.
- [x] 4.2 Add callable configured maintenance for tombstones, snapshots, and receipts. Verify recent cursors remain valid, removed-history cursors reset, uncertain inserts cannot be blindly retried, and cleanup is atomic or safely resumable. Document scheduling.
- [x] 4.3 Exercise browser-cache recovery and explicit resolution with the Sheets transport. Verify RAM-only candidate state, reload rediscovery, whole-batch refusal, pending generations, ID remapping, and schema/full-download reconciliation.

## 5. End-to-end and documentation

- [x] 5.1 Add deterministic endpoint tests simulating external edits in read/write windows. Verify observed changes and explicit capability limits without asserting exclusion against human edits.
- [x] 5.2 Add native-browser local-cache tests and explicitly opted-in live Sheets/script endpoint round trips using designated fixtures. Verify restart, paging, push refusal, retry recognition, and CRUD coexistence. Preserve credential-free default test collection and report actual live skips.
- [x] 5.3 Add apps/docs-site lifecycle, offline examples, deployment/setup, retention, cost limits, consistency opt-in, and troubleshooting. Verify executable examples and README/navigation/search links.

## 6. Final verification

- [x] 6.1 Run build/typecheck, focused Sheets/cache suites, and shared cache regressions. Verify packed optional entries and deployment resources, recording live-environment coverage explicitly.
- [x] 6.2 Run non-mutating Biome check, pnpm check, native browser checks, docs-site checks/build, and openspec validate add-sheets-cache-adapter --strict. Verify docs cover every changed API and capability boundary.

## Entry-point conformance (add-provider-entrypoint-separation)

- [x] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
