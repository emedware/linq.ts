<script lang="ts">
	import { onMount } from 'svelte'
	import DocsNav from '#lib/DocsNav.svelte'
	import type { PlaygroundModules } from '#lib/playground/runner.js'
	import { sampleQueries } from '#lib/playground/samples.js'
	import { preferredTheme } from '#lib/theme.js'

	let lqText = $state(sampleQueries[0].lq)
	let jsText = $state('')
	let activeTab = $state<'sql' | 'rows' | 'plan'>('sql')
	let status = $state<'idle' | 'loading' | 'ready' | 'error'>('idle')
	let statusText = $state('Loading playground…')
	let result = $state<{
		js: string
		sql: string
		bindings: unknown[]
		rows: unknown[]
		plan: string | null
	} | null>(null)
	let error = $state<{ message: string; clauseIndex?: number; fragment?: string } | null>(null)
	let sampleIndex = $state(0)
	let dark = $state(false)

	let lqEditorEl = $state<HTMLDivElement | null>(null)
	let jsEditorEl = $state<HTMLDivElement | null>(null)
	let cmReady = $state(false)
	let lqDispatch: ((v: string) => void) | null = null
	let jsDispatch: ((v: string) => void) | null = null
	let jsPrintWidth: () => number = () => 80

	const samples = sampleQueries

	let modsPromise: Promise<PlaygroundModules> | null = null
	function loadMods(): Promise<PlaygroundModules> {
		if (!modsPromise) {
			modsPromise = import('#lib/playground/runner.js').then((m) => m.loadPlaygroundModules())
		}
		return modsPromise
	}

	async function mountEditors(): Promise<(() => void) | undefined> {
		const [
			{ EditorView },
			{ basicSetup },
			{ javascript },
			{ defineLqLanguage, playgroundTheme },
			{ expressionRules }
		] = await Promise.all([
			import('@codemirror/view'),
			import('codemirror'),
			import('@codemirror/lang-javascript'),
			import('#lib/playground/lq-lang.js'),
			import('@linq.ts/lq/grammars')
		])
		if (!lqEditorEl || !jsEditorEl) return undefined
		const { Compartment } = await import('@codemirror/state')
		dark = preferredTheme() === 'dark'
		const lqThemeCompartment = new Compartment()
		const jsThemeCompartment = new Compartment()
		const lqLang = defineLqLanguage(expressionRules())
		const mk = (
			el: HTMLDivElement,
			initial: string,
			onChange: (v: string) => void,
			lang: unknown,
			compartment: InstanceType<typeof Compartment>
		) => {
			const view = new EditorView({
				parent: el,
				doc: initial,
				extensions: [
					basicSetup,
					lang as never,
					compartment.of(playgroundTheme(dark)),
					EditorView.updateListener.of((u) => {
						if (u.docChanged) onChange(u.state.doc.toString())
					})
				]
			})
			return view
		}
		const lqView = mk(
			lqEditorEl,
			lqText,
			(v) => {
				lqText = v
			},
			lqLang,
			lqThemeCompartment
		)
		const jsView = mk(
			jsEditorEl,
			jsText,
			(v) => {
				jsText = v
			},
			javascript({ typescript: true }),
			jsThemeCompartment
		)
		// The navbar toggle flips `<html data-theme>` without telling us —
		// watch it so the editors follow light/dark switches live.
		const syncDark = () => {
			const next = document.documentElement.dataset.theme === 'dark'
			if (next === dark) return
			dark = next
			lqView.dispatch({ effects: lqThemeCompartment.reconfigure(playgroundTheme(next)) })
			jsView.dispatch({ effects: jsThemeCompartment.reconfigure(playgroundTheme(next)) })
		}
		const observer = new MutationObserver(syncDark)
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['data-theme']
		})
		syncDark()
		lqDispatch = (v: string) => {
			if (lqView.state.doc.toString() !== v) {
				lqView.dispatch({ changes: { from: 0, to: lqView.state.doc.length, insert: v } })
			}
		}
		jsDispatch = (v: string) => {
			if (jsView.state.doc.toString() !== v) {
				jsView.dispatch({ changes: { from: 0, to: jsView.state.doc.length, insert: v } })
			}
		}
		// Column budget for the formatters, measured from the live JS editor:
		// content width ÷ monospace advance width. Falls back to 80 when the
		// editors aren't mounted (fallback textareas) or measurement fails.
		jsPrintWidth = () => {
			try {
				const advance = jsView.defaultCharacterWidth
				const contentWidth = jsView.contentDOM.clientWidth
				const padding =
					Number.parseFloat(getComputedStyle(jsView.contentDOM).paddingLeft || '0') +
					Number.parseFloat(getComputedStyle(jsView.contentDOM).paddingRight || '0')
				const cols = Math.floor((contentWidth - padding) / advance)
				if (Number.isFinite(cols) && cols >= 40) return cols
			} catch {
				// fall through to default
			}
			return 80
		}
		return () => {
			observer.disconnect()
			lqView.destroy()
			jsView.destroy()
		}
	}

	onMount(() => {
		let cancelled = false
		let dispose: (() => void) | undefined
		;(async () => {
			try {
				await loadMods()
				if (cancelled) return
				dispose = await mountEditors()
				if (cancelled) {
					dispose?.()
					return
				}
				cmReady = true
				status = 'idle'
				statusText = 'Ready — pick a sample or edit, then run.'
			} catch (e) {
				if (cancelled) return
				status = 'error'
				statusText = `Playground failed to load: ${(e as Error).message}`
			}
		})()
		return () => {
			cancelled = true
			cmReady = false
			dispose?.()
		}
	})

	async function runLq() {
		status = 'loading'
		statusText = 'Compiling…'
		error = null
		try {
			const mods = await loadMods()
			const { runLq: run } = await import('#lib/playground/runner.js')
			const out = await run(mods, lqText, {}, jsPrintWidth())
			result = { js: out.js, sql: out.sql, bindings: out.bindings, rows: out.rows, plan: out.plan }
			jsText = out.js
			jsDispatch?.(out.js)
			error = null
			status = 'ready'
			statusText = 'Done.'
		} catch (e) {
			error = e as { message: string; clauseIndex?: number; fragment?: string }
			status = 'error'
			statusText = 'Error — see below.'
		}
	}

	async function runJs() {
		status = 'loading'
		statusText = 'Evaluating JS…'
		error = null
		try {
			const mods = await loadMods()
			const { runJs: run } = await import('#lib/playground/runner.js')
			const out = await run(mods, jsText, {}, jsPrintWidth())
			result = { js: out.js, sql: out.sql, bindings: out.bindings, rows: out.rows, plan: out.plan }
			error = null
			status = 'ready'
			statusText = 'Done.'
		} catch (e) {
			error = e as { message: string; clauseIndex?: number; fragment?: string }
			status = 'error'
			statusText = 'Error — see below.'
		}
	}

	function pickSample(i: number) {
		sampleIndex = i
		lqText = samples[i].lq
		lqDispatch?.(samples[i].lq)
	}
</script>

<div class="breadcrumbs text-sm">
	<ul>
		<li><a href="/">Home</a></li>
		<li><a href="/lq/syntax">LQ DSL</a></li>
		<li>Playground</li>
	</ul>
</div>

<h1 class="text-4xl font-bold mt-2">Playground</h1>
<p class="py-4 opacity-80">
	Write the query once, run it anywhere — same comprehension, fluent JS, and parameterized SQL (pg
	dialect) side by side. Sources are <code>&#36;&#123;users&#125;</code> /
	<code>&#36;&#123;departments&#125;</code> (parity-fixture rows): the same placeholder model as the runtime
	tag. Everything runs in your browser only — nothing is sent anywhere.
</p>

<div class="flex gap-2 flex-wrap items-center mb-4">
	<label class="text-sm opacity-70" for="playground-sample">Sample:</label>
	<select
		id="playground-sample"
		class="select select-bordered select-sm"
		value={sampleIndex}
		onchange={(e) => pickSample(Number(e.currentTarget.value))}
	>
		{#each samples as s, i}
			<option value={i}>{s.label}</option>
		{/each}
	</select>
	<button class="btn btn-primary btn-sm" onclick={runLq} disabled={status === 'loading'}>
		lq → JS+SQL
	</button>
	<button class="btn btn-outline btn-sm" onclick={runJs} disabled={status === 'loading'}>
		JS → SQL
	</button>
	<span class="text-sm opacity-70" role="status">{statusText}</span>
</div>

{#if error}
	<div class="alert alert-error mb-4" role="alert">
		<div>
			<p class="font-bold">
				{#if error.clauseIndex !== undefined}
					Clause {error.clauseIndex}:
				{/if}
				Error
			</p>
			<p class="font-mono text-sm whitespace-pre-wrap">{error.message}</p>
			{#if error.fragment}
				<p class="font-mono text-xs opacity-70 mt-1">fragment: {error.fragment}</p>
			{/if}
		</div>
	</div>
{/if}

<div class="grid md:grid-cols-2 gap-4">
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title text-base">lq body</h2>
			<div
				bind:this={lqEditorEl}
				class="cm-host min-h-40 border border-base-300 rounded-box overflow-auto"
			></div>
			{#if !cmReady}
				<label class="text-xs opacity-70 mt-2 block" for="playground-lq-fallback">
					Edit the comprehension body (no backticks/tag).
				</label>
				<textarea
					id="playground-lq-fallback"
					class="textarea textarea-bordered w-full mt-1 font-mono text-sm"
					rows="6"
					bind:value={lqText}></textarea>
			{/if}
		</div>
	</div>
	<div class="card bg-base-100 border border-base-200">
		<div class="card-body">
			<h2 class="card-title text-base">fluent JS</h2>
			<div
				bind:this={jsEditorEl}
				class="cm-host min-h-40 border border-base-300 rounded-box overflow-auto"
			></div>
			{#if !cmReady}
				<label class="text-xs opacity-70 mt-2 block" for="playground-js-fallback">
					Generated chain — editable, then <code>JS → SQL</code>.
				</label>
				<textarea
					id="playground-js-fallback"
					class="textarea textarea-bordered w-full mt-1 font-mono text-sm"
					rows="6"
					bind:value={jsText}></textarea>
			{/if}
		</div>
	</div>
</div>

<div class="tabs tabs-boxed mt-4" role="tablist">
	<button
		role="tab"
		class="tab {activeTab === 'sql' ? 'tab-active' : ''}"
		onclick={() => (activeTab = 'sql')}
	>
		SQL+bindings
	</button>
	<button
		role="tab"
		class="tab {activeTab === 'rows' ? 'tab-active' : ''}"
		onclick={() => (activeTab = 'rows')}
	>
		Rows
	</button>
	<button
		role="tab"
		class="tab {activeTab === 'plan' ? 'tab-active' : ''}"
		onclick={() => (activeTab = 'plan')}
	>
		IDB plan
	</button>
</div>

<div class="mt-2">
	{#if activeTab === 'sql'}
		{#if result}
			<div class="card bg-base-100 border border-base-200">
				<div class="card-body p-0 overflow-auto">
					<pre class="p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap"><code
							>{result.sql}</code
						></pre>
				</div>
			</div>
			<p class="mt-2 font-mono text-sm opacity-80">
				bindings: <code>{JSON.stringify(result.bindings)}</code>
			</p>
		{:else}
			<div class="card bg-base-100 border border-base-200">
				<div class="card-body p-0 overflow-auto">
					<pre class="p-4 font-mono text-sm leading-relaxed whitespace-pre"><code
							>— run lq → JS+SQL —</code
						></pre>
				</div>
			</div>
		{/if}
	{:else if activeTab === 'rows'}
		{#if result}
			<div class="overflow-x-auto">
				<table class="table table-zebra table-sm w-full">
					<thead>
						<tr>
							{#if result.rows.length > 0 && typeof result.rows[0] === 'object' && result.rows[0] !== null}
								{#each Object.keys(result.rows[0] ?? {}) as col}
									<th class="font-mono">{col}</th>
								{/each}
							{:else if result.rows.length > 0}
								<th class="font-mono">value</th>
							{/if}
						</tr>
					</thead>
					<tbody>
						{#each result.rows as row}
							<tr>
								{#if typeof row === 'object' && row !== null}
									{#each Object.values(row) as cell}
										<td class="font-mono">{JSON.stringify(cell)}</td>
									{/each}
								{:else}
									<td class="font-mono">{JSON.stringify(row)}</td>
								{/if}
							</tr>
						{/each}
						{#if result.rows.length === 0}
							<tr><td class="opacity-60">(no rows)</td></tr>
						{/if}
					</tbody>
				</table>
			</div>
			<p class="mt-1 text-xs opacity-60">{result.rows.length} row(s)</p>
		{:else}
			<div class="card bg-base-100 border border-base-200">
				<div class="card-body p-0 overflow-auto">
					<pre class="p-4 font-mono text-sm leading-relaxed whitespace-pre"><code
							>— run lq → JS+SQL —</code
						></pre>
				</div>
			</div>
		{/if}
	{:else}
		<div class="card bg-base-100 border border-base-200">
			<div class="card-body p-0 overflow-auto">
				<pre class="p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap"><code
						>{result?.plan ?? '— run lq → JS+SQL —'}</code
					></pre>
			</div>
		</div>
	{/if}
</div>

<DocsNav
	next={{ href: '/lq/syntax', label: 'LQ syntax' }}
	related={[{ href: '/lq/expressions', label: 'Expression language' }]}
/>

<style>
	.cm-host :global(.cm-editor) {
		font-size: 0.85rem;
	}
</style>
