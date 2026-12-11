<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/editors/vscode">Editors</a></li>
		<li>TS Server plugin</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">TS Server plugin</h1>
<p class="py-4 opacity-80">
	The TypeScript Server plugin proxies <code>getSemanticDiagnostics</code> and reports <code>validateSourceWithRanges</code> diagnostics inside <code>lq</code> templates — mapped to the offending token or expression (unknown-member squiggles cover only the property, comparison mismatches cover the comparison), falling back to the clause and then the template only when nothing more precise is locatable. It also proxies <code>getQuickInfoAtPosition</code> for type hover (range variable <code>u: User</code>, direct member <code>u.age: number</code>) and <code>getCompletionsAtPosition</code> for member completion after <code>u.</code> or a partial name (<code>u.na</code>), with completion details showing member types. Completion replaces only the identifier prefix, leaving <code>u.</code> and surrounding query text intact. Hover and completion share the diagnostics' bindings and inferred types for single-<code>from</code> reads and supported write scopes (update/delete targets, both variables of source-driven writes, insert-source variables), respect clause visibility, and decline unsupported scopes (join/group/continuation reads, deeper chains like <code>u.a.b</code>), quoted literals, interpolations, and unknown types — native TypeScript behavior is preserved there, including unsaved edits via the current snapshot/program. Tag resolution: Tag resolution: <code>tsconfig.json</code> plugin entry <code>tagName</code> &gt; VSCode <code>lq.tagName</code> &gt; <code>lq</code>. Write templates get the same treatment: the <code>update</code>/<code>delete</code> target variable and the source-driven <code>insert</code> insertion-source variable are bound to their placeholder types, selected patch/insert fields are checked against the known target/source type, and syntax errors share the runtime clause-index messages. Unresolvable (dynamic-source) placeholders degrade to the syntax-only diagnostics — runtime source validation stays authoritative. No template-content-dependent return typing is inferred: the tag keeps one static <code>Queryable | WriteOnlyQueryable</code> signature everywhere.
</p>

<Code snippet={codeHtml['editors-tsplugin']} />
<DocsNav
	next={{ href: '/', label: 'Overview' }}
	related={[{ href: '/lq/syntax', label: 'LQ syntax' }]}
/>
