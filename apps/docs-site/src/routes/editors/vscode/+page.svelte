<script lang="ts">
import Code from '#lib/Code.svelte'
import DocsNav from '#lib/DocsNav.svelte'
import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/editors/vscode">Editors</a></li>
		<li>VSCode extension</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">VSCode extension</h1>
<p class="py-4 opacity-80">
	Install <a class="link" href="https://marketplace.visualstudio.com/items?itemName=emedware.vscode-lq">linq.ts — LQ DSL</a>
	(<code>emedware.vscode-lq</code>) from the Visual Studio Marketplace, or use the command below.
	Requires VS Code 1.85 or newer with the built-in TypeScript and JavaScript Language Features
	extension enabled. The query library is installed separately in your project.
</p>

<Code snippet={codeHtml['editors-vscode']} />

<h2 class="text-2xl font-bold mt-6">Features</h2>
<p class="py-4 opacity-80">
	Highlighting, diagnostics, type hover, and member completion work inside TypeScript, TSX,
	and JavaScript tagged templates. Completion follows static nested paths such as
	<code>u.address.city</code> and bindings across additional sources, joins, grouping,
	<code>let</code>, and continuations. Supported write targets and sources receive member
	feedback too. Definition navigation, spelling fixes, and conservative rename support are included.
	The extension supports embedded templates rather than standalone <code>.lq</code> files.
</p>

<h2 class="text-2xl font-bold mt-6">Configuration</h2>
<p class="py-4 opacity-80">
	The default <code>lq</code> tag needs no tsconfig plugin entry. For a custom tag, set
	<code>lq.tagName</code> in VS Code workspace settings; this updates semantic highlighting
	and TypeScript plugin feedback. Custom-tag highlighting requires semantic highlighting
	to be enabled. An explicit <code>tagName</code> on the <code>lq-editors</code> tsconfig
	plugin entry takes precedence for plugin feedback.
</p>

<h2 class="text-2xl font-bold mt-6">Troubleshooting and limits</h2>
<p class="py-4 opacity-80">
	After installing or updating, run <strong>Developer: Reload Window</strong> and
	<strong>TypeScript: Restart TS Server</strong>. Both bundled and workspace TypeScript are
	supported. For loading details, enable <code>typescript.tsserver.log</code> and open
	<strong>TypeScript: Open TS Server Log</strong>; look for <code>lq-editors</code>.
	Dynamic computed properties, arbitrary calls, and control-flow narrowing are outside
	the editor's inference. The plugin does not add query-result typing to <code>tsc</code>.
	Browser-based VS Code is not supported. See the
	<a class="link" href="/editors/ts-plugin">TypeScript plugin reference</a> for detailed behavior.
</p>

<DocsNav
	next={{ href: '/editors/ts-plugin', label: 'TS Server plugin' }}
	related={[{ href: '/lq/syntax', label: 'LQ syntax' }]}
/>
