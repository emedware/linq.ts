<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
<ul><li><a href="/">Home</a></li><li><a href="/google-sheets/setup">Google Sheets</a></li><li>Provider reference</li></ul>
</div>
<h1 class="text-4xl font-bold mt-2">Google Sheets provider</h1>
<p class="py-4 opacity-80">Deferred native-table reads through the memory pipeline, metadata-addressed CUD, and explicit capability boundaries. Local execution never implies cursor streaming or snapshot isolation; refresh happens per terminal.</p>
<Code snippet={codeHtml['sheets-query']} />
<h2 class="text-2xl font-bold mt-8">Local query execution</h2>
<p class="py-2 opacity-80 text-sm">Composition makes no requests. Each terminal refreshes metadata and reads current boundaries (new rows appear on later terminals), then evaluates through in-memory operators: partial/object predicates, joins, grouping, ordering, windows, aggregates, and materializers. Async iteration walks the fetched snapshot and closes on break. Diagnostics count requests and locally evaluated operators. Browser login and the <code>fixtures/sheets-fe</code> dogfood app are covered in the <a class="link" href="/google-sheets/setup">setup tutorial</a> (spreadsheets scope, fixed <code>http://localhost:5274</code> origin, disposable spreadsheet; mocked browser checks via <code>pnpm test:sheets:browser</code>, real-API checks via explicit <code>pnpm test:sheets:live</code>).</p>
<h2 class="text-2xl font-bold mt-8">Writes, formulas, capabilities</h2>
<p class="py-2 opacity-80 text-sm">Inserts append through the native table identity with supplied keys; metadata attaches afterwards (an append that succeeds while metadata attachment fails reports explicitly — recover with <code>prepareTable</code>, never a blind re-append). Updates write changed fields only (<code>null</code> skips, <code>''</code> clears); formula cells reject ordinary overwrites and untouched formulas are preserved. Appends rely on Sheets for formula population. Deletes clear the record's cells within its table. Upsert, mergeFrom, transactions, atomic batches, and versioned conditional writes reject before mutation.</p>
<Code snippet={codeHtml['sheets-scheduling']} />
<p class="py-2 opacity-80 text-sm">Scheduling scope: one scheduler instance promises capacity only for its participating requests — other applications sharing the Google project/principal consume the same real quota invisibly, so reactive 429 handling stays on. Defaults are conservative policy headroom (55/min per principal, 275/min per project per class, 8 attempts, 1s→32s capped backoff with jitter, 120s deadline), not measured remaining quota; every Retry-After hint is a lower bound and never causes early dispatch. Tokens are acquired at dispatch, never while queued. Writes retry only when definitely uncommitted or receipt-protected durable replay preserves the exact frozen request. Compatible same-turn reads may share one native batch request; writes never merge across independent submissions, and reads never coalesce across a write/freshness barrier. Custom transports are opaque: wrap them explicitly (<code>scheduleSheetsCall</code>) or disable their internal retry owner so exactly one owner retries.</p>
<Code snippet={codeHtml['sheets-errors']} />
<h2 class="text-2xl font-bold mt-8">Troubleshooting</h2>
<p class="py-2 opacity-80 text-sm">Blank cells decode as <code>null</code>; invalid values raise decoding errors with table/column/cell context. Unsupported chips need a codec. Missing/duplicate keys, ambiguous metadata, and key mismatches reject without row-number fallback. Metadata quotas surface resource-limit errors. Unknown append outcomes report indeterminate and must be reconciled by key.</p>
<DocsNav next={{ href: '/google-sheets/setup', label: 'Setup tutorial' }} related={[{ href: '/idb/writes', label: 'IDB writes' }]} />
