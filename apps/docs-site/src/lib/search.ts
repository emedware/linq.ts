/**
 * Client-side docs search index (static, SSR-safe).
 *
 * No fetch, no WASM, no async — a plain title/keyword table the layout
 * filters locally. Keep in sync with the nav groups in `+route.svelte`.
 */
export interface SearchEntry {
	href: string
	label: string
	group: string
	keywords: string
}

export const searchIndex: SearchEntry[] = [
	{
		href: '/',
		label: 'Overview',
		group: 'Start',
		keywords:
			'linq overview from where select orderby quickstart install in-memory sql dsl collections data stores',
	},
	{
		href: '/collections',
		label: 'Work with arrays and sets',
		group: 'Collections',
		keywords:
			'collections arrays sets sync quickstart cookbook recipes dedup join group semantics imports bundle',
	},
	{
		href: '/collections/quickstart',
		label: 'Collection quickstart',
		group: 'Collections',
		keywords: 'collections quickstart sync from where select toArray plain array no plugin',
	},
	{
		href: '/collections/cookbook',
		label: 'Cookbook',
		group: 'Collections',
		keywords:
			'cookbook recipes dedup distinct join group reconcile merge flatten paging native equivalent mutation',
	},
	{
		href: '/collections/semantics',
		label: 'Semantics',
		group: 'Collections',
		keywords:
			'semantics laziness repeated enumeration generator one-shot equality ordering sync async mutation',
	},
	{
		href: '/collections/imports',
		label: 'Imports & bundles',
		group: 'Collections',
		keywords:
			'imports narrow full memory sync-read async lq bundle sizes reproducible base plugin umbrella',
	},
	{
		href: '/data-stores',
		label: 'Query and update data stores',
		group: 'Data stores',
		keywords: 'data stores sql knex sqlite indexeddb binding inspection transaction availability',
	},
	{
		href: '/data-stores/quickstart',
		label: 'Store quickstart',
		group: 'Data stores',
		keywords: 'data store quickstart knex sqlite binding inspection commit rollback local tarball',
	},
	{
		href: '/data-stores/execution',
		label: 'Execution boundaries',
		group: 'Data stores',
		keywords:
			'execution translation client streaming transaction unsupported entity tracking relationship pushdown',
	},
	{
		href: '/coming-from-linq',
		label: 'Coming from LINQ',
		group: 'Start',
		keywords:
			'csharp c# linq differences partial predicates cud writes receiver projection comparison versus',
	},
	{
		href: '/install',
		label: 'Installation',
		group: 'Start',
		keywords:
			'install pnpm npm workspace build test biome core knex knex lq editors private tarball local',
	},
	{
		href: '/quickstart',
		label: 'Quickstart',
		group: 'Start',
		keywords:
			'quickstart from users where orderby take range deferred toArray toSQL streaming collections data stores hubs',
	},
	{
		href: '/core/filtering',
		label: 'Filtering',
		group: 'Core',
		keywords:
			'where filter predicate partial object example first single last elementAt orDefault any all contains skipWhile takeWhile snapshot literal null undefined empty conjunction',
	},
	{
		href: '/core/projection',
		label: 'Projection',
		group: 'Core',
		keywords: 'select projection map shape distinct value equality stableKey',
	},
	{
		href: '/core/ordering-paging',
		label: 'Ordering & paging',
		group: 'Core',
		keywords:
			'orderBy orderByDescending thenBy skip take skipWhile takeWhile reverse append prepend skipLast takeLast chunk zip sequence paging page',
	},
	{
		href: '/core/joins',
		label: 'Joins',
		group: 'Core',
		keywords: 'join groupJoin scope outer inner DefaultIfEmpty left join group join',
	},
	{
		href: '/core/set-ops',
		label: 'Set operations',
		group: 'Core',
		keywords:
			'union intersect except concat distinct sequenceEqual unionBy intersectBy exceptBy distinctBy',
	},
	{
		href: '/core/aggregations',
		label: 'Aggregations',
		group: 'Core',
		keywords:
			'count longCount sum avg min max aggregate groupBy aggregateBy countBy probe partial predicate object',
	},
	{
		href: '/core/observation',
		label: 'Observation & view listeners',
		group: 'Core',
		keywords:
			'watch observe view listeners observation coverage dirty changed changes toArray toList toHashSet toDictionary toLookup subscribe exact delivery snapshots keyed unsubscribe invalidate memory arrays sets cache pull reconciliation reset pov auto-sync host signals limitation',
	},
	{
		href: '/writes',
		label: 'Tables & transactions',
		group: 'Writes',
		keywords:
			'cud writes tables transactions store table native verbs insert update delete upsert mergeFrom lib db read-only',
	},
	{
		href: '/writes/verb-methods',
		label: 'Verb methods',
		group: 'Writes',
		keywords:
			'verb methods writes mem store native verbs insert insertGet update updateGet delete deleteGet upsert mergeFrom match patch allowFullTable expected one lq equivalents',
	},
	{
		href: '/extension-kit',
		label: 'Writing a provider',
		group: 'Extension kit',
		keywords:
			'provider extension kit custom backend howto Queryable ATable AStore doExecute parsePredicate MemQueryable',
	},
	{
		href: '/knex/provider',
		label: 'Provider setup',
		group: 'Knex SQL',
		keywords:
			'knex provider setup sqlite postgres table from range repeat empty KnexStore store transaction',
	},
	{
		href: '/knex/sql-lowering',
		label: 'SQL lowering',
		group: 'Knex SQL',
		keywords:
			'toSQL toQueryPlan lowering parameterized bindings deferred ir DbValue engine join set ops CTE partial predicate object null counterexample structured collation',
	},
	{
		href: '/knex/streaming',
		label: 'Streaming',
		group: 'Knex SQL',
		keywords:
			'streaming cursor for await iterate buffer probe LIMIT executedQueries statement budget',
	},
	{
		href: '/knex/diagnostics',
		label: 'Diagnostics & budgets',
		group: 'Knex SQL',
		keywords:
			'diagnostics executedQueries budget unsupported materialize error catalog boolean marker case when',
	},
	{
		href: '/idb/provider',
		label: 'Provider setup',
		group: 'IndexedDB',
		keywords:
			'indexeddb idb provider setup browser store from keyPath schema onupgradeneeded version fake-indexeddb IndexedDbStore',
	},
	{
		href: '/idb/queries',
		label: 'Queries & key ranges',
		group: 'IndexedDB',
		keywords:
			'idb keyrange IDBKeyRange only bound cursor index keyPath deferred streaming take ordering paging reverse client-side fallback residual partial predicate object shape projection',
	},
	{
		href: '/idb/writes',
		label: 'Writes',
		group: 'IndexedDB',
		keywords:
			'idb writes store execute readwrite insert update delete upsert mergeFrom transaction commit rollback',
	},
	{
		href: '/idb/cache',
		label: 'Cached store & sync',
		group: 'IndexedDB',
		keywords:
			'browser cached store idb cache sync pull push resolve conflict pov indexeddb offline pending pendingRevision creationRequestId knex cache tracking setup maintain retention opaque cursor durable batches replay recovery reconciliation journal batchRequestId retainReplayEpochs auto-sync startAutoSync leader backoff debounce resetPartition storageEstimate getStatus subscribeStatus online visibility invalidation',
	},
	{
		href: '/mongodb',
		label: 'MongoDB provider',
		group: 'MongoDB',
		keywords:
			'mongodb provider setup aggregation pipeline collection schema BSON lookup group cursor streaming toPipeline MongoProvider',
	},
	{
		href: '/mongodb/provider',
		label: 'Provider setup',
		group: 'MongoDB',
		keywords:
			'mongodb provider setup collection db schemas codecs caller-owned client MongoProvider from',
	},
	{
		href: '/mongodb/aggregation',
		label: 'Aggregation pipeline',
		group: 'MongoDB',
		keywords:
			'aggregation pipeline lookup group having match sort limit unwind toPipeline toQueryPlan guard null missing BSON capability matrix',
	},
	{
		href: '/postgrest',
		label: 'PostgREST provider',
		group: 'PostgREST',
		keywords:
			'postgrest provider setup rest http postgres fetch headers baseUrl uniqueKeys paging count exact Content-Range CORS PostgrestProvider toRequestPlan',
	},
	{
		href: '/postgrest/provider',
		label: 'Provider setup',
		group: 'PostgREST',
		keywords:
			'postgrest provider setup baseUrl fetch headers Authorization token rotation uniqueKeys resources PostgrestProvider from',
	},
	{
		href: '/postgrest/paging',
		label: 'Paging & capabilities',
		group: 'PostgREST',
		keywords:
			'postgrest paging Content-Range count exact first single any elementAt window capability matrix toRequestPlan CORS snapshot',
	},
	{
		href: '/playground',
		label: 'Playground',
		group: 'LQ DSL',
		keywords:
			'playground try live lq js sql rows idb plan compile toSQL sample filter join group interactive editor',
	},
	{
		href: '/lq/syntax',
		label: 'LQ syntax',
		group: 'LQ DSL',
		keywords:
			'lq from where orderby select let comprehension dsl template desugar method calls receiver shorthand projection bare field duplicate output',
	},
	{
		href: '/lq/join-group',
		label: 'LQ joins & grouping',
		group: 'LQ DSL',
		keywords:
			'join into groupJoin DefaultIfEmpty left join group by into select into continuation range variable',
	},
	{
		href: '/lq/expressions',
		label: 'Expression language',
		group: 'LQ DSL',
		keywords:
			'expression language string ops startsWith contains group aggregates entries count sum avg Math placeholder structural',
	},
	{
		href: '/lq/plugin',
		label: 'Build plugin',
		group: 'LQ DSL',
		keywords:
			'plugin build validate compile validate-only unplugin vite rollup esbuild webpack tag custom global SyncLqTag sync-types declare global no runtime import direct-verb emit parser-free write target source guards diagnostics runtime tag lq-build skill global sync fixture insert Set bundle sizes refresh',
	},
	{
		href: '/lq/writes',
		label: 'LQ writes',
		group: 'LQ DSL',
		keywords:
			'lq writes update delete insert write-only writeOptions allowFullTable expected result-mode await assimilation count toArray thenable retry new command source-driven transaction scoped binding',
	},
	{
		href: '/editors/vscode',
		label: 'VSCode extension',
		group: 'Editors',
		keywords:
			'vscode extension vsix semantic tokens textmate injection emedware.vscode-lq install completion hover diagnostics marketplace',
	},
	{
		href: '/editors/ts-plugin',
		label: 'TS Server plugin',
		group: 'Editors',
		keywords:
			'typescript server plugin diagnostics tagName validateSourceWithRanges semantic diagnostics create proxy',
	},
]

export function searchDocs(query: string, limit = 8): SearchEntry[] {
	const q = query.trim().toLowerCase()
	if (!q)
		return [
			{
				href: '/google-sheets/setup',
				label: 'Sheets setup',
				group: 'Sheets',
				keywords:
					'google sheets native table setup format convert to table keys prepareTable metadata spreadsheetId service account oauth',
			},
			{
				href: '/google-sheets/provider',
				label: 'Sheets provider',
				group: 'Sheets',
				keywords:
					'google sheets provider query write formula capabilities indeterminate blank decoding metadata troubleshooting',
			},
			{
				href: '/google-sheets/coordination',
				label: 'Sheets write coordination',
				group: 'Sheets',
				keywords:
					'google sheets coordination lock apps script deploy endpoint busy indeterminate receipt replay status human edits concurrent writers',
			},
			{
				href: '/google-sheets/cache',
				label: 'Sheets cache sync',
				group: 'Sheets',
				keywords:
					'google sheets cache sync offline browser indexeddb snapshot companion sheets participating-apps consistency allowParticipatingAppConsistency maintenance retention tombstones pagination',
			},
		]
	const terms = q.split(/\s+/)
	const scored = searchIndex
		.map((e) => {
			const hay = `${e.label} ${e.group} ${e.keywords} ${e.href}`.toLowerCase()
			let score = 0
			for (const t of terms) {
				if (e.label.toLowerCase().includes(t)) score += 3
				else if (hay.includes(t)) score += 1
				else return null
			}
			return { e, score }
		})
		.filter((x): x is { e: SearchEntry; score: number } => x !== null)
		.sort((a, b) => b.score - a.score)
	return scored.slice(0, limit).map((s) => s.e)
}
