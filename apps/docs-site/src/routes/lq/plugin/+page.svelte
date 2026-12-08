<script lang="ts">
	import Code from '#lib/Code.svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import { codeHtml } from '#lib/snippets.gen.js'
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/lq/syntax">LQ DSL</a></li>
		<li>Build plugin</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Build plugin</h1>
<p class="py-4 opacity-80">
	<code>lq</code> templates always parse at runtime — so strings keep working with zero setup. The
	build plugin (<code>@linq.ts/lq/plugin</code>, node-only, unplugin-compatible: vite, rollup,
	webpack, esbuild) parses them earlier instead: in <code>validate-only</code> (default) it fails
	the build with the same clause-index diagnostics the runtime tag would throw, including write
	templates (<code>update</code>/<code>delete</code>/<code>insert</code> heads validate through the
	shared write path with the same diagnostics); in <code>compile</code> (opt-in) mode it
	additionally rewrites statically analyzable templates to
	<code>from(...).where(...).select(...)</code>
	chains for reads and parser-free direct-verb write calls (via <code>@linq.ts/lq/emit</code>
	helpers) for writes — each referenced placeholder expression is evaluated once at construction,
	guards run at execution with the same source diagnostics, so compiled writes execute once and
	match the runtime tag. Unanalyzable templates are left on the runtime tag untouched rather than
	half-compiled (custom tag names via <code>lqPlugin({'{'} tag: 'linq' {'}'})</code>), so compile
	mode can never diverge from what the runtime would do.
</p>

<Code snippet={codeHtml['lq-plugin']} />

<h2 class="text-2xl font-bold mt-6">Global <code>lq</code> (no runtime import)</h2>
<p class="py-4 opacity-80">
	Fully compiled output references only method calls plus <code>@linq.ts/lq/emit</code> helpers (for
	writes) — never the <code>lq</code> tag value. So sources need no <code>from '@linq.ts/lq'</code>
	import: declare the tag as an ambient global and let the plugin erase every template at build time
	(dev-only fallback: assign <code>globalThis.lq</code> from <code>@linq.ts/lq</code> if some template
	stays uncompiled).
</p>

<Code snippet={codeHtml['lq-global']} />

<h2 class="text-2xl font-bold mt-6">Sync pattern over <code>@linq.ts/core/sync</code></h2>
<p class="py-4 opacity-80">
	Type the global as the sync surface and back it at build time with compiled calls over <code>
		@linq.ts/core/sync
	</code>
	roots — no async import, no promise in the path. Write <code>select</code>s must project object
	rows (<code>select {'{'} n: e.n {'}'}</code>; scalar <code>select e</code> is rejected, same rule
	as the runtime tag). Full agent guide: <code>packages/lq/skills/build/SKILL.md</code> (ships with
	the <code>@linq.ts/lq</code> npm tarball as the <code>lq-build</code> skill).
</p>

<Code snippet={codeHtml['lq-sync-insert']} />

<h2 class="text-2xl font-bold mt-6">Rollup + compiled-sync dogfood</h2>
<p class="py-4 opacity-80">
	<code>fixtures/lq-sync</code> applies the skill end to end: one compiled sync <code>lq</code>
	command inserts even numbers from a source <code>Set</code> into a target <code>Set</code> via
	<code>@linq.ts/core/sync</code>, then displays <code>2,4,6,8</code>. It installs
	<code>@linq.ts/core</code>
	+ <code>@linq.ts/lq</code> from packed tarballs (workspace-excluded, like an external user),
	bundles with rollup twice (plain + terser-minified, deps inlined via <code>nodeResolve</code>),
	and its test asserts both bundles hold the expected numbers and carry no parser markers (<code>
		desugar
	</code>, <code>constructLqWrite</code>, <code>acorn</code>). Current sizes:
	<code>dist/bundle.js 74,214 bytes (gzip 18,097)</code>,
	<code>dist/bundle.min.js 33,012 bytes (gzip 8,403)</code> (ceilings in
	<code>scripts/report-sizes.mjs</code> + <code>test/bundle.test.mjs</code>). Re-verify with
	<code>sh fixtures/lq-sync/refresh.sh</code>
	(repacks tarballs, clean <code>npm install</code>, build + bundle + test).
</p>

<Code snippet={codeHtml['lq-plugin-rollup']} />
<DocsNav
	next={{ href: '/editors/vscode', label: 'VSCode extension' }}
	related={[{ href: '/editors/ts-plugin', label: 'TS Server plugin' }]}
/>
