<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/lq/syntax">LQ DSL</a></li>
		<li>Expression language</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Expression language</h1>
<p class="py-4 opacity-80">
	Fragments are the JS-compatible expression surface: comparisons, arithmetic, string ops, group aggregates via <code>entries.*</code>, <code>Math.*</code>. Collection spots (<code>in</code> / <code>join&hellip;in</code>) consume source placeholders structurally — exactly one <code>&#36;&#123;&hellip;&#125;</code> holding the collection itself. Value spots (predicates, keys, projections) compile through emitted <code>.bind()</code>: a bare identifier (<code>where u.age &gt; &#36;&#123;k&#125;</code>) emits <code>.bind(&#123; k &#125;)</code>; any other expression emits a global <code>const __vN = (expr)</code> plus <code>.bind(&#123; __vN &#125;)</code>, so the same rows return on mem and knex. A free identifier that is neither a range variable, a <code>let</code>, nor a bound key fails explicitly (<code>unknown range variable</code>) instead of compiling to <code>undefined</code>.
</p>

<Code snippet={codeHtml['lq-expr']} />
<DocsNav
	next={{ href: '/lq/plugin', label: 'Build plugin' }}
	related={[{ href: '/lq/plugin', label: 'Build plugin' }]}
/>
