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
	The TypeScript Server plugin proxies <code>getSemanticDiagnostics</code> and reports <code>validateSourceWithRanges</code> diagnostics inside <code>lq</code> templates — mapped to the offending token or expression (unknown-member squiggles cover only the property, comparison mismatches cover the comparison), falling back to the clause and then the template only when nothing more precise is locatable. It also proxies <code>getQuickInfoAtPosition</code> for type hover (range variable <code>u: User</code>, nested member <code>u.address.city: string</code>, nullability retained) and <code>getCompletionsAtPosition</code> for member completion after <code>u.</code>, a partial name (<code>u.na</code>), or a nested path (<code>u.address.ci</code>), with completion details showing member types. Completion replaces only the identifier prefix, leaving the qualifier and surrounding query text intact. Hover and completion share the diagnostics' bindings and inferred types across reads — additional sources (<code>from item in u.items</code>), <code>let</code> bindings, ordinary joins (key-side scoping: <code>on</code> sees outer bindings, <code>equals</code> sees the join variable), group joins (<code>into matches</code> with <code>DefaultIfEmpty()</code> null extension), grouping (<code>g.key</code>, <code>g.count()</code> and other supported aggregates), select continuations (<code>select ... into row</code>, repeatable with scope reset) — and supported write scopes (update/delete targets, both variables of source-driven writes, insert-source variables). Unions complete only members shared by all known non-null alternatives and never narrow from predicates; unknown sources suppress invented members while keeping feedback for known bindings — native TypeScript behavior is preserved for interpolations, quoted literals, computed access, unsupported calls, and ordinary code, including unsaved edits via the current snapshot/program. Tag resolution: <code>tsconfig.json</code> plugin entry <code>tagName</code> &gt; VSCode <code>lq.tagName</code> &gt; <code>lq</code>. Write templates get the same treatment: the <code>update</code>/<code>delete</code> target variable and the source-driven <code>insert</code> insertion-source variable are bound to their placeholder types, selected patch/insert fields are checked against the known target/source type, and syntax errors share the runtime clause-index messages. Unresolvable (dynamic-source) placeholders degrade to the syntax-only diagnostics — runtime source validation stays authoritative. No template-content-dependent return typing is inferred: the tag keeps one static <code>Queryable | WriteOnlyQueryable</code> signature everywhere. Definition navigation resolves a bound range variable to its query declaration and a supported direct member to its TypeScript property declaration (including across files); spelling quick fixes offer individually selectable corrections for unknown members and visible variables only, ranked by edit distance with no fix-all action. Type mismatches and structural repairs are excluded; ranges reflect current snapshots.
	Query-local rename covers one clause-local binding and its bound uses per template (continuation resets give reused names distinct identities; receiver shorthand expands to preserve output keys).
	Bidirectional property rename works from LQ members and TypeScript declarations/uses: native locations first, then
	symbol-matched LQ references (direct members, receiver shorthand, typed write target keys) across the current project,
	with read aliases preserved, unrelated identities excluded, and conservative declines instead of partial edits.
	<b>How it loads:</b> `@linq.ts/lq-editors` is private and never published to npm — it ships inside the <a class="link" href="/editors/vscode">VS Code extension</a> (<code>emedware.vscode-lq</code>), whose manifest registers it via <code>typescriptServerPlugins</code>. For the default <code>lq</code> tag no tsconfig entry is needed; the entry below only pins a custom tag per repo — and it only works when the plugin module is actually resolvable (extension-bundled or locally installed), never by <code>npm install</code> alone. The browser-compatible <code>@linq.ts/lq-editors/analysis</code> entry exposes the same host-neutral scope/type analysis (schema adapter, no compiler) for playground consumers, but no playground UI uses it yet — it is <b>not</b> wired into the in-browser <a class="link" href="/playground">playground</a>, and no worker transport ships. No new query syntax, no arbitrary JavaScript type inference, no universal refactoring.
</p>

<Code snippet={codeHtml['editors-tsplugin']} />
<DocsNav
	next={{ href: '/', label: 'Overview' }}
	related={[{ href: '/lq/syntax', label: 'LQ syntax' }]}
/>
