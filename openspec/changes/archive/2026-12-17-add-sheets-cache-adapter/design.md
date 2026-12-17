# Design

## Context

The shared CacheSyncTransport exposes describe, pull, and push. Its current descriptor lacks a consistency-scope field. The planned MongoDB cache adapter also proposes capability advertisement, so additive fields must be reconciled with that change. The browser cache executes local CUD through IndexedDB. Sheets already has logical keys, row developer metadata, native-table discovery, contextual failures, and explicit formula rules. There are no transactional database triggers or a native change feed in this provider.

This change depends on add-sheets-write-coordination and its server-owned atomic batch seam. See proposal.md and the sheets-cache-sync delta for scope.

## Goals / Non-Goals

Implement the shared wire protocol for participating applications with incremental client transfers and durable server observation state. External human changes are detected by full scans, including missing keys and formula effective values. Intermediate human edits between scans are outside the observation model.

## Decisions

### Transport and consistency advertisement

Ship google-sheets/cache for browser transport creation and describe/pull/push calls, and google-sheets/cache-server for setup, maintenance, server handlers, and deployment assets. Keep the remote cache transport independent of LINQ query roots. Browser applications can use only push/pull and query their local tables.

Add optional consistencyScope and pull/push/pagination capabilities to shared discovery metadata, reusing the fields introduced by other adapter changes if already implemented. Sheets advertises participating-app consistency. Existing transports with omitted fields retain their existing contract. The browser cache requires an explicit allowParticipatingAppConsistency option for Sheets pushes. This extends client capability negotiation without weakening existing store-cache-sync guarantees for other adapters.

### Durable state in companion sheets

Setup creates reserved hidden sheets for store generations, key-indexed current observed rows/fingerprints, tombstones, creation receipts, generated-key counters, and paginated snapshots. Hide them for organization and use supported protection for maintenance boundaries. Hosts retain control of spreadsheet permissions. Validate reserved-sheet ownership markers and reject damaged state explicitly. Use stable native table IDs and complete keys, never cached row numbers.

Observation holds the coordinator lock, reads all configured native tables, and compares decoded keyed rows with the durable observed state. Persist changed identities and tombstones with a monotonic observation sequence. Each identity needs only its most recent observed value/change boundary. For pagination, persist an immutable captured snapshot with a token and configured expiry. A restart reloads the same durable state. Batches that cannot fit one atomic publication fail with a resource-limit outcome before modifying business data.

A scan across tables can see human edits at different instants. The cursor identifies a server observation, and the participating-app guarantee is explicit. Every subsequent request rescans from durable state. The first implementation does not claim a transactionally consistent snapshot against human editing or formula recalculation.

### Push and ordinary CRUD share tracking

Under the same script lock, scan and publish newly observed external changes first, then compare submitted identities with changes since referenceCursor. One true conflict refuses every proposed business mutation while the scan's observation metadata may persist. Equal desired fields and absent-row deletes are explicit no-ops. Read-only formula fields reject as write targets.

Plan all accepted business writes, logical deletes, row identity metadata, key allocations, observed-state updates, and insertion receipts into a single spreadsheets.batchUpdate. The batch seam supplied by the coordination change owns request construction and supported native table append addressing. Appends reserve final coordinates within the same batch so metadata and receipts attach to the same new rows. Unresolvable shapes reject before mutation. Keep the existing logical-delete rule that clears table cells without removing neighboring table content.

Once cache setup is active, coordinated ordinary CRUD executes under the same coordinator lock and authority, but does not itself publish observed state — the next cache scan observes its writes, and scan-before-push boundary validation detects them before any conflicting push commits. (Review amendment: direct in-CRUD publication was descoped; observation-on-scan provides the same guarantee because every pull/push rescans under the lock.) Independent direct provider instances remain external writers and are discovered on scans. No nested lock is acquired by internal planning helpers.

After commit, read actual resulting values under ownership, including formula outcomes. Publish any newly observed result differences before issuing the response cursor. If result capture or metadata reconciliation fails after commit, report an indeterminate outcome. Future requests rescan, and receipts prevent duplicate appends. Human changes occurring during result capture remain outside atomic conflict guarantees and appear as observed current values.

### Identities, retry, and deletion

Reuse supplied logical keys by default. Allow an explicitly configured generated numeric key column, whose positive allocator is initialized from validated existing keys and advanced in the accepted batch. Rescan before allocation to account for human-inserted keys. Allocate negative temporary keys locally and remap declared foreign keys in the batch using shared ordering helpers. Reject unsupported cycles and missing references before commit.

Persist creationRequestId, authenticated namespace, table identity, original creation fingerprint, assigned key, and deletion state in companion receipts. Receipts commit with insertion and survive later deletion until retention expires. Retry lookup precedes insertion planning. Return the original identity or its deleted outcome. An expired reference requires reset and explicit reconciliation of uncertain pending insertions.

### Setup, recovery, and maintenance

Provide idempotent setup and callable maintenance handlers under the same coordinator lock. Setup validates native schemas, keys, codecs, declared foreign keys, formulas, and reserved names before enabling the adapter. No triggers are required for human edits. Schema generation is derived or explicitly bumped when compatible descriptors change, and incompatible observed schema changes cause reset-required.

Maintenance reclaims expired immutable snapshots, tombstones, and receipts and advances only necessary cursor/retry horizons. Age-based tombstone reclamation raises the retained floor to the newest reclaimed tombstone boundary, so a cursor that still needed that deletion becomes reset-required instead of silently missing it; valid recent cursors remain usable. Partial metadata cleanup must either publish its new horizon atomically or be safely resumable without accepting an unsupported cursor. Hosts schedule maintenance through application code.

Bind state and cursors to spreadsheet/store, schema generation, authorized namespace/POV, and visibility generation. Host authentication authorizes every request. Scope scans before returning records, and invalidate cursors when host-declared visibility changes. Full reset preserves browser pending changes for explicit reconciliation.

## Risks / Trade-offs

- Full scans consume Sheets quotas even for incremental browser pulls. Document costs and provide diagnostic scan counts and configured size limits.
- Human edits may race with application pushes and edit metadata. Advertise the boundary and detect damaged state, preserving an explicit reset path.
- Formula recalculation may lag a write. Report observed effective values and later observations honestly rather than synthesizing results.
- Companion sheets consume spreadsheet capacity. Apply configurable retention and reject oversized atomic batches explicitly.
- Lost acknowledgements cannot establish whether a human subsequently changed the inserted row. Receipts preserve insertion identity while pulls return its current observed state.

## Migration Plan

Land write coordination first. Deploy upgraded trusted handlers, run cache setup explicitly, then enable browser capability opt-in. Keep all participating CRUD and sync applications on that authority. Test the deployable endpoint on designated live fixture resources using existing explicit opt-in guards. On rollback, disable cache clients before unregistering tracking handlers or removing companion sheets. Retain receipts through the configured retry window.

## References

Atomic batch validation and the collaborator boundary are documented by Google. https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). Google-sheets/cache owns browser push/pull transport. Google-sheets/cache-server owns companion setup, maintenance, trusted handlers, and server assets. It uses coordination client/contracts without importing the coordinated LINQ provider.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.

## Durable submission integration

Use [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) as the recovery contract. Use the cache journal supplied by add-durable-client-batches. Keep whole-batch terminal receipts alongside per-insert creation receipts, with accepted mutations and receipts in the same Sheets batch. The shared coordinator owns receipt lookup and replay validity, avoiding duplicate receipt authorities.

Freeze submitted operations before dispatch and preserve later edits separately. A deliberate revised operation gets a new ID after the earlier outcome is reconciled. Existing no-blind-retry rules continue to apply to unsupported or uncertain operations, while negotiated replay sends the unchanged journaled request. Expired receipts require explicit reconciliation.

Because the terminal receipt commits in the same native batch as the accepted mutations, it records the planned acceptance (planned cursor, planner-canonical rows). For a request carrying a `batchRequestId`, the first accepted response returns that recorded result too (byte-identical to its replay); the post-commit observation still runs and publishes value refinements (e.g. formula outcomes) at a newer boundary, which the next pull from the returned cursor delivers. Requests without `batchRequestId` return the post-commit observed values directly.
