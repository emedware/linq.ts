<script lang="ts">
	import Code from '#lib/Code.svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/lq/syntax">LQ DSL</a></li>
		<li>Syntax</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">LQ syntax</h1>
<p class="py-4 opacity-80">
	Comprehension with JS operators — the same <code>===</code>, <code>&amp;&amp;</code>, ternaries
	and method calls you write in lambdas. One <code>from</code> opens the query over a source;
	<code>let</code>
	inlines textually, <code>where</code> repeats, one <code>orderby</code>, one terminal
	<code>select</code>. Every clause desugars to the fluent call you already know — no second
	execution path. C# readers: see <a class="link" href="/coming-from-linq">Coming from LINQ</a> for the three departures at a glance. Sources are provider-agnostic: an array, a <code>Set</code>, an in-memory query,
	or a knex query (<code>provider.from('users')</code>) — the same template compiles to SQL on knex.
</p>

<Code snippet={codeHtml['lq-syntax']} />

<h2 class="text-2xl font-bold mt-6">Receiver shorthand</h2>
<p class="py-4 opacity-80">
	<code>select u.&#123; ... &#125;</code> copies fields from one entity without repeating the range
	variable — shorthand for the ordinary object form with the same provider behavior and laziness.
	Bare fields (<code>id</code>) expand to <code>id: u.id</code>; explicit entries keep their
	expression scope and can compute or rename. Output names must be unique across bare and explicit
	entries (including equivalent quoted spellings), and the receiver must be a visible range
	variable.
</p>

<Code snippet={codeHtml['lq-receiver']} />

<h2 class="text-2xl font-bold mt-6">Multiple sources</h2>
<p class="py-4 opacity-80">
	A second <code>from</code> over a member (<code>from o in c.orders</code>) flattens
	the member on every row. When a later clause still uses the outer variable, both
	scopes stay visible and results match the runtime tag — in async and sync flavors.
	Member-<code>from</code> on Knex keeps the provider's explicit
	<code>selectMany</code> error instead of materializing client-side.
</p>

<Code snippet={codeHtml['lq-multi-source']} />

<h2 class="text-2xl font-bold mt-6">Execution parity</h2>
<p class="py-4 opacity-80">
	The same template runs three ways — fluent calls, the runtime <code>lq</code> tag, and
	build-plugin compiled output — on memory and Knex/SQLite. The shared matrix
	(<code>pnpm test:parity</code>) pins fixed rows for filter/project, ordered paging,
	explicit binding with quoted SQL-like text, select-into joins, group aggregate
	filters, writes and transaction rollback; SQL cells assert bound <code>?</code>
	parameters and one statement per terminal. Dialect-specific null/collation
	behavior stays outside the shared matrix. The runnable
	<code>sh fixtures/sqlite-cli/refresh.sh</code> example shows the parameterized
	report plus committed and rolled-back writes with no credentials.
</p>
<DocsNav
	next={{ href: '/lq/join-group', label: 'Joins & grouping' }}
	related={[{ href: '/lq/expressions', label: 'Expression language' }]}
/>
