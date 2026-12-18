<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/idb/provider">IndexedDB</a></li>
		<li>Cached store &amp; sync</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Browser cached store &amp; sync</h1>
<p class="py-4 opacity-80">
	<code>@linq.ts/idb/cache</code> keeps complete tables durably in IndexedDB, partitioned by store and UI-selected POV, and journals coalesced pending writes. Ordinary verbs and <code>lq</code> writes run locally first (generated keys get negative temporary IDs); <code>pull()</code>, <code>push()</code>, and <code>sync()</code> are explicit. A conflicting pull keeps the candidate cursor and remote values in RAM only — the durable cursor advances only after <code>resolve()</code> accepts remote, keeps local, or supplies replacement values.
</p>

<Code snippet={codeHtml['cache-sync']} />

<h2 class="text-2xl font-bold mt-8">Server tracking (<code>@linq.ts/knex/cache-server</code>)</h2>
<p class="py-2 opacity-80 text-sm">
	<code>setupCacheTracking(knex, descriptor)</code> is idempotent: it validates stable primary keys (composite supported), discovers or accepts declared foreign keys, bootstraps existing rows, and installs insert/update/delete triggers writing companion metadata under a per-store transactional clock — so raw SQL from any client is tracked in its own transaction. <code>KnexCacheServer</code> serves opaque-cursor pulls (bootstrap, incremental, paginated) and whole-batch conditional pushes with desired-state no-ops, <code>creationRequestId</code> retry recognition, and FK-ordered temp-ID remapping. <code>maintain(...)</code> is called by your scheduler: it reclaims tombstones/receipts and expires older cursors, which then require a full re-download (pending edits survive for reconciliation). Hosts own authentication and routing: pass <code>authGeneration</code> so cursors are scoped to the authorized namespace, and mount <code>createCacheHttpHandlers(server)</code> (framework-neutral, from <code>@linq.ts/core/cache-http-server</code> / <code>@linq.ts/knex/cache-server</code>) on the server or the injected <code>createFetchCacheTransport(url)</code> from <code>@linq.ts/core/cache-http</code> on the client — browser bundles never import the Knex/driver graph. <code>@linq.ts/knex/cache</code> remains a deprecated server-only alias of <code>cache-server</code>.
</p>

<h2 class="text-2xl font-bold mt-8">Durable client batches (crash recovery)</h2>
<p class="py-2 opacity-80 text-sm">
	Pushes are journaled before dispatch (<code>@linq.ts/core/durable-batches</code> executor + <code>@linq.ts/idb/durable-batches</code> storage; the cached store integrates it automatically): the exact request — stable <code>batchRequestId</code>, reference cursor and submitted generations — is frozen in IndexedDB, so a browser close after the remote commit but before the acknowledgement recovers without duplicating effects. Endpoints advertise negotiated replay in <code>describe</code> (<code>replay.supported</code> + server-issued epoch/token); replay-capable servers (e.g. <code>KnexCacheServer</code> via <code>@linq.ts/knex/cache-server</code>) store whole-batch receipts transactionally with the business writes and return the original terminal result — accepted or refused — for duplicate submissions. After a reload, <code>cache.durableSubmission()</code> inspects an unresolved record, <code>cache.recoverDurable()</code> replays/applies it (newer local edits stay pending), and <code>cache.discardDurableSubmission()</code> is the explicit reconciliation decision for expired or unsupported replay — it never implies remote rollback. Credentials are resolved fresh at execution time and are never written to the journal; storage eviction/clearing is the documented durability boundary.
	</p>
	<p class="py-2 opacity-80 text-sm">
		<strong>Deployment order:</strong> run <code>setupCacheTracking</code> on the server first (it installs the batch-receipt table and migrates pre-replay installs by adding <code>replay_epoch</code>), then enable client replay. Configure server retention with <code>KnexCacheServer</code> with <code>retention.retainReplayEpochs</code> — the same window is advertised in <code>describe().replay.windowEpochs</code> and enforced on both acceptance and cleanup; <code>maintain()</code> advances epochs and reclaims expired receipts. Client-side, completed journal records are reclaimed after <code>durable.retentionMs</code> (default 7 days). <strong>Legacy limits:</strong> caches created before durable batches cannot reconstruct a previously lost RAM-only submission — those edits exist only as durable pending changes and reconcile through the normal pull/push conflict flow, never as an exact retry. Expired replay (outside the server window) surfaces as <code>reconciliation-required</code>: inspect <code>durableSubmission()</code>, then either recover against a replay-capable endpoint or <code>discardDurableSubmission()</code> as an explicit decision (pending edits are retained; remote effects are not rolled back by a local discard).
	</p>
	<p class="py-2 opacity-80 text-sm">
		Recovery is coordinated per partition: the journal check/recovery happens inside the same lock as push preparation, so a second tab cannot prepare a replacement submission while one is unresolved. <code>takeoverDurable()</code> bumps the persisted owner generation after a tab pauses/crashes; stale owners then fail their acknowledgement transaction. Local edits during a push survive as newer-generation pending records.
	</p>
<Code snippet={codeHtml['durable-batches']} />

<h2 class="text-2xl font-bold mt-8">Automatic sync (<code>@linq.ts/idb/cache-auto</code>)</h2>
<p class="py-2 opacity-80 text-sm">
	<code>startAutoSync(cache, options)</code> is a thin orchestrator over the explicit operations above — it never touches a transport directly, so lock, generation, candidate, and POV rules are inherited unchanged. It syncs on startup, on <code>online</code>, and when the tab becomes visible again; optional <code>debounceMs</code> pushes after local writes (coalescing bursts via the status subscription) and optional <code>intervalMs</code> polls. Work pauses while hidden or offline. Triggers are single-flight per partition (an in-flight run plus at most one coalesced follow-up) and leader-only across tabs: the leader holds the partition leadership lock through the same <code>CacheCoordination</code> (Web Locks + BroadcastChannel by default), and a surviving tab takes over when the leader stops or closes. Without Web Locks the coordination degrades to in-process election — documented best-effort. Failures retry with exponential backoff and jitter in RAM only (<code>backoffBaseMs</code>/<code>backoffCapMs</code>), reset on success, and never mutate durable pending state. A conflicted outcome stops automatic push and surfaces <code>conflictPending</code> until explicit <code>resolve()</code> clears the candidate; <code>reset-required</code> and durable <code>reconciliation-required</code> likewise pause automation without tight-looping. On startup and leader takeover the orchestrator first recovers any unresolved durable submission (exact request ID/payload/cursor retained across backoff) before starting new work. An optional host-supplied <code>subscribeInvalidations</code> (SSE/WebSocket-shaped) triggers a pull subject to the same rules. Retry timers and completion handling stay bound to the originating partition and leadership generation: an automatic run that fails after the tab switches POV schedules no retry for the newly active partition. <code>handle.stop()</code>/<code>dispose()</code> removes every listener and timer (in-flight syncs settle); starting twice returns the same handle.
</p>
<p class="py-2 opacity-80 text-sm">
	<strong>Status:</strong> <code>getStatus(part?)</code> and <code>subscribeStatus(listener)</code> (on <code>@linq.ts/idb/cache</code>) expose <code>pendingCount</code>, <code>pendingRevision</code> (local-write counter for debounce/change detection), <code>syncing</code>, <code>lastSyncAt</code>, <code>lastOutcome</code>/<code>lastError</code>, <code>conflictPending</code>, <code>resetRequired</code>, durable journal state, and the cursor — pending/cursor/reset state is durable in IndexedDB, so status after reload reflects stored truth. Notifications are coalesced per microtask and listener errors are isolated. <strong>Reset:</strong> <code>resetPartition(part?)</code> purges rows, pending changes, staging, cursor metadata, and that POV's journal records for exactly one partition in one native transaction (logout/POV-wipe); the next pull bootstraps. <code>storageEstimate()</code> wraps <code>navigator.storage.estimate()</code> and rejects explicitly where unsupported.
</p>
<Code snippet={codeHtml['cache-auto-sync']} />

<h2 class="text-2xl font-bold mt-8">Notes</h2>
<p class="py-2 opacity-80 text-sm">
	The POV is a UI selection only; server authentication supplies authority, and <code>localStorage</code> may remember the selected POV as a preference — IndexedDB is the source of truth. MongoDB and other adapters can implement the same <code>CacheSyncTransport</code> contract later, and auto-sync composes with any of them through the store surface. The per-store tracking lock serializes tracked writes, an intentionally simple initial correctness model.
</p>

<DocsNav
	next={{ href: '/writes', label: 'Writes' }}
	related={[{ href: '/idb/writes', label: 'Writes' }, { href: '/idb/provider', label: 'Provider setup' }]}
/>
