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
	<code>from(...).bind(...).where(...).select(...)</code>
	chains for reads and parser-free direct-verb write calls (via <code>@linq.ts/lq/emit</code>
	helpers) for writes — value placeholders emit <code>.bind({`{ k }`})</code> for bare
	identifiers and <code>const __vN = (expr)</code> + <code>.bind({`{ __vN }`})</code> otherwise,
	each referenced placeholder expression evaluated once at construction,
	guards run at execution with the same source diagnostics, so compiled writes execute once and
	match the runtime tag. Every language-valid template compiles in both flavors
	(custom tag names via <code>lqPlugin({'{'} tag: 'linq' {'}'})</code>);
	language-invalid templates fail the build with the shared clause-index
	diagnostic. Only language errors reject a template — provider limits
	(e.g. member-<code>from</code> on Knex, scalar <code>into</code> keys on
	SQLite) stay execution-time errors, identical for runtime and compiled code.
</p>

<Code snippet={codeHtml['lq-plugin']} />

<p class="py-4 opacity-80">
	Compile mode supports <code>where</code> after <code>group … into g</code>:
	key-only filters emit before <code>groupBy</code>, while aggregate and mixed
	filters emit its HAVING predicate. This includes <code>where g.count() &gt; 1</code>,
	with runtime-identical results on memory and Knex and one SQL statement.
	Both forms also pass <code>validate-only</code> mode.
</p>

<h2 class="text-2xl font-bold mt-6">Global <code>lq</code> (no runtime import)</h2>
<p class="py-4 opacity-80">
	Fully compiled output references only method calls plus <code>@linq.ts/lq/emit</code> helpers (for
	writes) — never the <code>lq</code> tag value. So sources need no <code>from '@linq.ts/lq'</code>
	import: declare the tag as an ambient global and let the plugin erase every template at build time.
	For validate-only / runtime use only, assign the tag explicitly from
	<code>@linq.ts/lq</code> — compile-only apps ship no <code>globalThis.lq</code> fallback and no
	runtime parser.
</p>

<Code snippet={codeHtml['lq-global']} />

<h2 class="text-2xl font-bold mt-6">Sync pattern over <code>@linq.ts/core/sync</code></h2>
<p class="py-4 opacity-80">
	Type the global as the sync surface and back it at build time with compiled calls over <code>
		@linq.ts/core/sync
	</code>
	roots — no async import, no promise in the path. Write <code>select</code>s must project object
	rows (<code>select {'{'} n: e.n {'}'}</code>; scalar <code>select e</code> is rejected, same rule
	as the runtime tag). Sync compilation (<code>flavor: 'sync'</code>) automatically
	injects static bare imports for each required memory family
	(<code>import '@linq.ts/core/mem-order'</code>,
	<code>import '@linq.ts/core/mem-insert'</code>, ... — derived from lowered
	operations, deduplicated, existing imports never duplicated); async
	compilation (default + explicit) injects none — async memory apps import
	their narrow plugins (or the full <code>import '@linq.ts/core/mem'</code>
	umbrella) explicitly, and provider-native (Knex) operations need no memory
	import at all. Fluent and runtime-tag code paths use the same explicit
	imports: no automatic module loading anywhere.
	Full agent guide: <code>packages/lq/skills/build/SKILL.md</code> (ships with
	the <code>@linq.ts/lq</code> npm tarball as the <code>lq-build</code> skill).
</p>

<Code snippet={codeHtml['lq-sync-insert']} />

<h2 class="text-2xl font-bold mt-6">Rollup + compiled-sync dogfood</h2>
<p class="py-4 opacity-80">
	<code>fixtures/lq-sync</code> tests packed tarballs as an external application would.
	Its bundle matrix covers base filtering/projection (displaying <code>3..8</code>),
	ordering (displaying <code>1..8</code>), insert-only and combined queries
	(displaying <code>2,4,6,8</code>), full <code>mem</code> imports, and missing-plugin controls.
	Each entry produces plain and terser-minified Rollup bundles, with raw and gzip size checks,
	parser-free and self-contained output assertions, and feature-isolation checks.
	Published installer files are explicitly marked as side-effectful so bare imports survive bundling.
</p>
<p class="py-4 opacity-80">
	Measured minified sizes are: base <code>10,765 bytes (gzip 3,632)</code>,
	ordering-only <code>12,153 bytes (gzip 4,044)</code>,
	insert-only <code>21,028 bytes (gzip 6,543)</code>, and
	full-memory compiled insert <code>36,298 bytes (gzip 9,862)</code>.
	Optional plugins own argument preparation and result construction as well as operator algorithms.
	Compiled read-only modules use a read-root adapter that omits table shells and write executors
	for raw iterables; existing queryables pass through unchanged. Normal
	<code>@linq.ts/core/sync</code> roots and compiled write helpers retain writable table behavior.
	Re-verify with <code>sh fixtures/lq-sync/refresh.sh</code>
	(repacks tarballs, clean install, build, bundles, size checks, and tests).
</p>

<Code snippet={codeHtml['lq-plugin-rollup']} />
<DocsNav
	next={{ href: '/editors/vscode', label: 'VSCode extension' }}
	related={[{ href: '/editors/ts-plugin', label: 'TS Server plugin' }]}
/>
