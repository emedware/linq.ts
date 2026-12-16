# Tasks

## 1. Contracts and executor

- [x] 1.1 Add core/durable-batches envelope, state, registry, transactional storage, and recovery interfaces following provider-entrypoints. Verify serialization/version checks, immutable payloads, fresh-auth injection, and browser/direct-provider import isolation. Document standalone usage.
- [x] 1.2 Implement state transitions and recovery dispatch. Verify persistence failure prevents send, possibly-sent is committed before dispatch, unknown outcomes pause without safe replay, and cancellation never implies remote rollback.
- [x] 1.3 Add optional stable request ID, replay token/epoch, discovery capability, and result validation to cache-sync contracts. Verify old request/transport compatibility and namespace/schema/fingerprint errors. Document the capability handshake.

## 2. IndexedDB storage and cached-store integration

- [x] 2.1 Implement idb/durable-batches with injected existing database/transaction scope or standalone storage. Verify quota failure, versioned upgrade, reopen recovery, conditional state transitions, and no credentials in stored envelopes. Document storage-clearing limitations.
- [x] 2.2 Integrate atomic cache preparation of exact requests, IDs, cursor, and submitted generations. Verify edits before/after dispatch and reload preserve the frozen payload and subsequent local writes. Preserve existing pending edits during database upgrade.
- [x] 2.3 Integrate atomic result application with journal completion, rows, key/FK mappings, pending generations, and cursor. Verify abort at every acknowledgement boundary, duplicate local application, reset/schema expiry recovery, and existing RAM-only conflict behavior.
- [x] 2.4 Add cross-tab recovery ownership and stale-acknowledgement checks. Verify paused-owner takeover, duplicate dispatch handling, POV switching, reauthentication, and partition-safe reconciliation. Document recovery inspection and explicit discard semantics.

## 3. Existing Knex replay endpoint

- [x] 3.1 Add transactional request receipt schema, authenticated scope/fingerprint uniqueness, and replay capability through canonical cache-server exports. Verify concurrent identical requests, incompatible reuse, accepted result replay, and original refused result replay on SQLite and PostgreSQL.
- [x] 3.2 Commit accepted request receipts with business/companion changes and existing insertion receipts. Verify lost acknowledgement for insert/update/delete/mixed batches and request rollback on constraints. Replayed results retain original mappings/cursor even after later remote edits.
- [x] 3.3 Add replay epoch issuance and safe retention maintenance. Verify receipt cleanup cannot re-execute an old accepted request, valid-window receipts survive cleanup, and revoked authorization cannot retrieve historic results. Document deployment order and retention configuration.

## 4. Adapter handoff and crash verification

- [x] 4.1 Verify planned Sheets, MongoDB, PostgREST, MySQL, and auto-sync integrations use shared contracts and their own atomic receipt boundaries. Keep concrete new adapter implementations in their respective changes. Document dependencies without modifying the in-progress entrypoint-separation plan.
- [x] 4.2 Add fault-injection tests covering shutdown before send, during request, after remote commit, after reply persistence, and during local acknowledgement. Verify native browser close/reopen and multi-tab recovery against an actual replay-capable endpoint.
- [x] 4.3 Add standalone durable-command and cached-store examples, plus apps/docs-site routes/snippets/search and README guidance. Verify executable imports, recovery status, explicit reconciliation, legacy migration limits, and independent browser bundles.

## 5. Final verification

- [x] 5.1 Run build/typecheck, focused journal/cache/Knex tests, shared regressions, packed ESM/CJS/types checks, and native browser fixtures. Record live PostgreSQL availability separately and verify all crash scenarios.
- [x] 5.2 Run non-mutating Biome check, pnpm check, docs-site checks/build, and openspec validate add-durable-client-batches --strict. Verify all modified plans and order.md are coherent and apps/docs-site documents every new API and recovery boundary.

## Entry-point conformance (add-provider-entrypoint-separation)

- [x] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
