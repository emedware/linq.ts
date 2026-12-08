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
	One domain, three spellings over the same <code>users</code> rows. Reads stand alone — writes enter only when you mutate (see <a class="link" href="/writes">Writes</a>). In <code>lq</code>, sources interpolate as template placeholders (<code>from u in &#36;&#123;users&#125;</code>) like any other value.
</p>

<h2 class="text-2xl font-bold mt-6">In-memory</h2>
<div class="mt-2">
<Code snippet={codeHtml['quickstart-mem']} />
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
