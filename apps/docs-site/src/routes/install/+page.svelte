<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Installation</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Installation</h1>
<p class="py-4 opacity-80">
	Add the packages your app reads from. <code>@linq.ts/core</code> is the surface; the SQL provider and the DSL are separate installs. <code>@linq.ts/core</code> and <code>@linq.ts/lq</code> publish to npm; <code>@linq.ts/knex</code> and <code>@linq.ts/idb</code> are private workspace packages — install them from local tarballs built from this repo. New here? Start with <a class="link" href="/collections">arrays and sets</a> or <a class="link" href="/data-stores">data stores</a>.
</p>

<div class="mt-4">
<Code snippet={codeHtml['install-library']} />
</div>

<div class="grid md:grid-cols-2 gap-4 mt-6">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Which package when</h2>
			<ul class="list-disc list-inside text-sm opacity-80 space-y-1">
				<li><code>@linq.ts/core</code> — always: <code>Queryable</code> shape + in-memory roots</li>
				<li><code>@linq.ts/knex</code> — when you query SQL (knex peer)</li>
				<li><code>@linq.ts/idb</code> — when you query IndexedDB in the browser</li>
				<li><code>@linq.ts/lq</code> — when you want comprehensions (+ <code>./plugin</code> at build time)</li>
			</ul>
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title">Contributing</h2>
			<p class="text-sm opacity-80">This page is for library users. To hack on linq.ts itself, clone <code>github.com/eddow/linq.ts</code> and see the repo README (<code>pnpm install && pnpm build</code>). Release gate: <code>pnpm verify:release</code> runs build + typecheck + tests + <code>biome check .</code> + existing gates + packed consumer-smoke fixture + Sheets fixture build + execution-parity matrix + credential-free SQLite fixture (live Sheets OAuth stays a separate manual checklist — see repo README). Parity details: <code>pnpm test:parity</code> runs the shared fluent/runtime/compiled matrix on memory and SQLite; <code>sh fixtures/sqlite-cli/refresh.sh</code> runs the runnable SQLite report/write example. To see the IndexedDB provider against native browser storage, run the runnable fixture: <code>sh fixtures/idb-browser/refresh.sh</code>, then <code>npm run test:browser</code> inside <code>fixtures/idb-browser</code> (needs Chromium: <code>npx playwright install chromium</code>).</p>
		</div>
	</div>
</div>
<DocsNav
	next={{ href: '/quickstart', label: 'Quickstart' }}
	related={[{ href: '/', label: 'Home' }]}
/>
