<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Coming from LINQ</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Coming from LINQ</h1>
<p class="py-4 opacity-80">
	Same fluent shape as C# LINQ, three deliberate departures: predicates can be data instead of
	lambdas, tables carry their own write verbs, and <code>lq</code> comprehensions project without
	repeating the range variable. Each section shows the C# you know, the linq.ts equivalent, and a
	link to the full reference.
</p>

<h2 class="text-2xl font-bold mt-8">Partial-object predicates</h2>
<p class="py-2 opacity-80 text-sm">
	C# predicates are always lambdas: <code>users.Where(u =&gt; u.Age == 30 &amp;&amp; u.Department == "IT")</code>.
	Every unary predicate here — <code>where</code>, <code>first / single / last</code> (+
	<code>OrDefault</code>), <code>any</code>, <code>all</code>, <code>count</code>,
	<code>longCount</code> — also takes a partial object: fields AND-match,
	<code>undefined</code> is omitted, <code>null</code> matches only <code>null</code>,
	<code>&#123;&#125;</code> matches every row. Same form on all providers, same form in CUD match
	arguments. Full semantics: <a class="link" href="/core/filtering">Filtering</a>.
</p>
<div class="mt-2">
<Code snippet={codeHtml['versus-linq-partial']} />
</div>

<h2 class="text-2xl font-bold mt-8">CUD on the table, in both spellings</h2>
<p class="py-2 opacity-80 text-sm">
	LINQ is read-only — persistence lives in a separate ORM with its own change tracker.
	Here every root <em>is</em> a table: <code>insert / update / delete / upsert</code> (each with
	a <code>*Get</code> twin) plus source-driven <code>mergeFrom / deleteFrom</code>, all taking the
	same lambda-or-partial match forms as <code>where</code>. Writes are deferred commands with
	result modes, guarded by <code>allowFullTable</code> and <code>expected</code>, atomic under
	transactions. Reference: <a class="link" href="/writes/verb-methods">Verb methods</a>; the
	comprehension spelling: <a class="link" href="/lq/writes">LQ writes</a>.
</p>
<div class="mt-2">
<Code snippet={codeHtml['versus-linq-cud']} />
</div>
<p class="py-2 opacity-80 text-sm">
The same commands as comprehension heads — operation-first, same guards, same result modes:
</p>
<div class="mt-2">
<Code snippet={codeHtml['versus-linq-cud-lq']} />
</div>

<h2 class="text-2xl font-bold mt-8">Receiver projections in lq</h2>
<p class="py-2 opacity-80 text-sm">
	C# projects with anonymous types — <code>select new &#123; u.Id, u.Name &#125;</code> —
	repeating the range variable per field. <code>select u.&#123; … &#125;</code> copies fields
	from one entity without repeating it: bare names expand to <code>name: u.name</code>, explicit
	entries compute or rename with joined variables still in scope. Same provider behavior and
	laziness as the object form. Full syntax: <a class="link" href="/lq/syntax">LQ syntax</a>.
</p>
<div class="mt-2">
<Code snippet={codeHtml['versus-linq-receiver']} />
</div>
<DocsNav
	next={{ href: '/core/filtering', label: 'Filtering' }}
	related={[{ href: '/quickstart', label: 'Quickstart' }, { href: '/writes', label: 'Writes' }, { href: '/lq/syntax', label: 'LQ syntax' }]}
/>
