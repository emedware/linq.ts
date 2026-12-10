<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li>Quickstart</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Quickstart</h1>
<p class="py-4 opacity-80">
	One domain, three spellings over the same <code>users</code> rows. Reads stand alone — writes enter only when you mutate (see <a class="link" href="/writes">Writes</a>). In <code>lq</code>, sources interpolate as template placeholders (<code>from u in &#36;&#123;users&#125;</code>) like any other value. New here? Pick a path: <a class="link" href="/collections">arrays and sets</a> or <a class="link" href="/data-stores">data stores</a> — this page shows how all three spellings meet on shared operators (<a class="link" href="/core/filtering">Core reference</a>).
</p>

<h2 class="text-2xl font-bold mt-6">In-memory</h2>
<div class="mt-2">
<Code snippet={codeHtml['quickstart-mem']} />
</div>

<h2 class="text-2xl font-bold mt-8">In-memory plugins</h2>
<p class="py-2 opacity-80 text-sm">
	Base queries need no opt-in; each optional read, write, and transaction family is enabled by one side-effect-only import (no values exported). A full-memory umbrella (<code>import '@linq.ts/core/mem'</code>, no API values) enables every family at once; the cross-provider <code>join-across</code> runner stays separate. Note the names: <code>mem</code> imported from <code>@linq.ts/core</code> is the shared store <em>value</em> (query roots and factories), while the bare <code>import '@linq.ts/core/mem'</code> module is side-effect-only and exports no query API.
</p>
<div class="mt-2">
<Code snippet={codeHtml['memory-plugins']} />
</div>

<h2 class="text-2xl font-bold mt-8">Same shape on SQL</h2>
<div class="mt-2">
<Code snippet={codeHtml['quickstart-sql']} />
</div>

<h2 class="text-2xl font-bold mt-8">As a comprehension</h2>
<div class="mt-2">
<Code snippet={codeHtml['quickstart-lq']} />
</div>

<h2 class="text-2xl font-bold mt-8">Paging + aggregates</h2>
<div class="mt-2">
<Code snippet={codeHtml['quickstart-page']} />
</div>

<h2 class="text-2xl font-bold mt-8">Deferred + inspectable</h2>
<div class="mt-2">
<Code snippet={codeHtml['quickstart-deferred']} />
</div>
<DocsNav
	next={{ href: '/core/filtering', label: 'Filtering' }}
	related={[{ href: '/quickstart', label: 'Quickstart' }]}
/>
