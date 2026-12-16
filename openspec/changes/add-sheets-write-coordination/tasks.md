# Tasks

## Durable execution prerequisite

- [ ] 0.2 Integrate [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) after add-durable-client-batches. Opted-in durable Sheets operations use a stable batch request ID and durable terminal receipts. Receipt lookup and fingerprint validation run under the coordinator lock. Accepted business writes and receipts share one native Sheets batch. Standalone coordination setup provides a minimal receipt sheet. Multi-call shapes that cannot meet that boundary remain explicit reconciliation-required. Verify closed-browser recovery, concurrent duplicate dispatch, incompatible ID reuse, receipt expiry, and atomic acknowledgement where applicable. Update docs-site and retain explicit recovery-required outcomes.

## 0. Entry-point separation

- [ ] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Contracts and deployable authority

- [ ] 1.1 Add optional coordination contracts, validated command/IR payloads, scope metadata, and contextual busy/indeterminate errors. Verify serialization, unsupported-expression rejection, and no lock parameters in verbs/lq. Document coordinated guarantees.
- [ ] 1.2 Add the Apps Script source/build/manifest and authenticated endpoint dispatch. Verify the generated bundle runs without Node globals, rejects unauthorized spreadsheets/operations, and redacts credentials. Document explicit deployment and principal verification.
- [ ] 1.3 Implement shared script-lock acquisition, bounded waits, scoped nested execution, and finally cleanup. Verify two users and two tabs serialize, timeout makes no mutation, and failures release ownership. Document the single-authority deployment requirement.

## 2. Provider routing and atomic execution

- [ ] 2.1 Route opted-in CRUD and prepareTable through server execution. Reuse shared schema/key/formula validation and safe expression evaluation. Verify verbs, runtime lq, compiled lq, and explicit command parity against fresh rows, including unsupported expression errors and direct-transport regressions.
- [ ] 2.2 Implement trusted server batch planning and one-native-batch commit, including table-local logical deletion and metadata addressing. Verify invalid native requests apply nothing, formulas/neighboring cells survive, and over-limit plans reject before mutation. Document which ordinary CRUD operations still have indeterminate multi-call outcomes.
- [ ] 2.3 Add hooks allowing a trusted cache handler to contribute observation metadata and receipts to the same batch. Verify scoped reuse avoids nested lock acquisition and untrusted clients cannot inject arbitrary Sheets requests.
- [ ] 2.4 Add optional status-range configuration and reporting. Verify matching-owner cleanup, tampered/stale cells have no lock authority, user/session display is safe, and cleanup failure does not hold a lock. Document advisory status behavior.

## 3. Integration and documentation

- [ ] 3.1 Add deterministic fake-coordinator concurrency and disconnect coverage. Verify no blind append retries after indeterminate mutation and all lifecycle scenarios in sheets-write-coordination/spec.md.
- [ ] 3.2 Extend existing explicitly opted-in live Sheets fixtures to exercise two concurrent application callers through a deployed script endpoint. Verify serialization and native batch failure with designated disposable resources, preserve live guards, and report unavailable credentials as an actual skip.
- [ ] 3.3 Add docs-site deployment, setup, CRUD examples, status configuration, troubleshooting, and human-edit boundaries. Verify executable snippets, routes, and package README links.

## 4. Final verification

- [ ] 4.1 Run package build/typecheck, focused coordination and existing Sheets tests, and applicable shared regression suites. Verify optional ESM/CJS/types and deployable script assets in packed contents.
- [ ] 4.2 Run non-mutating Biome check, pnpm check, docs-site checks/build, and openspec validate add-sheets-write-coordination --strict. Verify all changed APIs and behavior are reflected in apps/docs-site and record live checks separately.

## Entry-point conformance (add-provider-entrypoint-separation)

- [ ] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
