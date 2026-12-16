import type {
	CacheSyncDescribeResult,
	CacheSyncRetentionPolicy,
	CacheSyncStoreDescriptor,
	CacheSyncTableDescriptor,
} from '@linq.ts/core/cache-sync'
import { validateCacheSyncDescriptor } from '@linq.ts/core/cache-sync'
import type { Knex } from 'knex'

export type CacheDialect = 'sqlite' | 'pg'
export interface CacheSetupOptions {
	namespace?: string
	authGeneration?: string | (() => string)
	/** Replay retention window in epochs (advertised + enforced server-side). */
	replayWindowEpochs?: number
}
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
export function assertCacheIdentifier(name: string, what: string): string {
	if (!IDENT.test(name)) throw new Error(`cache tracking: invalid ${what} identifier '${name}'.`)
	return name
}
export function cacheDialect(knex: Knex): CacheDialect {
	const raw =
		(knex as unknown as { client?: { dialect?: string; config?: { client?: string } } }).client
			?.dialect ??
		(knex as unknown as { client?: { config?: { client?: string } } }).client?.config?.client ??
		''
	const d = String(raw).toLowerCase()
	if (d === 'sqlite3' || d === 'better-sqlite3' || d === 'sqlite') return 'sqlite'
	if (d === 'pg' || d === 'postgres' || d === 'postgresql' || d === 'pglite') return 'pg'
	throw new Error(
		`cache tracking: unsupported dialect '${raw || 'unknown'}'. Supported dialects: sqlite3, pg.`
	)
}
/**
 * F3: migrate pre-existing tracking tables installed before replay support:
 * add `replay_epoch` to `_linq_cache_store` (and ensure the batch receipts
 * table exists) so `maintain()` never fails on legacy installs.
 */
export async function migrateCacheTracking(knex: Knex): Promise<void> {
	const dialect = cacheDialect(knex)
	const cols =
		dialect === 'sqlite'
			? ((await knex.raw(`PRAGMA table_info(${CACHE_STORE_TABLE})`)) as { name: string }[]).map(
					(r) => r.name
				)
			: pgRows<{ name: string }>(
					await knex.raw(
						`select column_name as name from information_schema.columns where table_name = ?`,
						[CACHE_STORE_TABLE]
					)
				).map((r) => r.name)
	if (cols.length > 0 && !cols.includes('replay_epoch')) {
		const tt = dialect === 'pg' ? 'bigint' : 'INTEGER'
		await knex.raw(
			`ALTER TABLE ${CACHE_STORE_TABLE} ADD COLUMN replay_epoch ${tt} NOT NULL DEFAULT 0`
		)
	}
	const tt = dialect === 'pg' ? 'text' : 'TEXT'
	const it = dialect === 'pg' ? 'bigint' : 'INTEGER'
	await knex.raw(
		`CREATE TABLE IF NOT EXISTS ${CACHE_BATCH_RECEIPT_TABLE} (namespace ${tt} NOT NULL, store_id ${tt} NOT NULL, batch_request_id ${tt} NOT NULL, schema_generation ${tt} NOT NULL, fingerprint ${tt} NOT NULL, replay_epoch ${it} NOT NULL, result_json ${tt} NOT NULL, created_seq ${it} NOT NULL DEFAULT 0, PRIMARY KEY (namespace, store_id, batch_request_id))`
	)
}
export function metaTable(table: string): string {
	return `_linq_cache_meta_${assertCacheIdentifier(table, 'table')}`
}
export const CACHE_CLOCK_TABLE = '_linq_cache_clock'
export const CACHE_STORE_TABLE = '_linq_cache_store'
export const CACHE_RECEIPT_TABLE = '_linq_cache_creation_receipts'
export const CACHE_BATCH_RECEIPT_TABLE = '_linq_cache_batch_receipts'
export interface EffectiveCacheSchema {
	descriptor: CacheSyncStoreDescriptor
	tables: Map<string, CacheSyncTableDescriptor & { columnTypes: Record<string, string> }>
}
interface ColInfo {
	name: string
	type: string
	pk: number
	dflt?: string | null
}
/** pg raw() resolves to { rows } (not an array); sqlite resolves to rows. */
function pgRows<T>(v: unknown): T[] {
	if (Array.isArray(v)) return v as T[]
	const rows = (v as { rows?: unknown })?.rows
	return Array.isArray(rows) ? (rows as T[]) : []
}
async function columnInfo(knex: Knex, dialect: CacheDialect, table: string): Promise<ColInfo[]> {
	assertCacheIdentifier(table, 'table')
	if (dialect === 'sqlite') {
		const rows = (await knex.raw(`PRAGMA table_info(${table})`)) as {
			name: string
			type: string
			pk: number
		}[]
		return rows.map((r) => ({ name: r.name, type: String(r.type ?? ''), pk: Number(r.pk ?? 0) }))
	}
	const rows = pgRows<{ name: string; type: string; dflt: string | null }>(
		await knex.raw(
			`select column_name as name, data_type as type, column_default as dflt from information_schema.columns where table_name = ? order by ordinal_position`,
			[table]
		)
	)
	const pkRows = pgRows<{ name: string }>(
		await knex.raw(
			`select kcu.column_name as name from information_schema.table_constraints tc join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema where tc.constraint_type = 'PRIMARY KEY' and tc.table_name = ?`,
			[table]
		)
	)
	const pkSet = new Set(pkRows.map((r) => r.name))
	return rows.map((r) => ({
		name: r.name,
		type: String(r.type ?? ''),
		pk: pkSet.has(r.name) ? 1 : 0,
		dflt: r.dflt,
	}))
}
async function foreignKeys(
	knex: Knex,
	dialect: CacheDialect,
	table: string
): Promise<NonNullable<CacheSyncTableDescriptor['foreignKeys']>> {
	if (dialect === 'sqlite') {
		const rows = (await knex.raw(`PRAGMA foreign_key_list(${table})`)) as {
			id: number
			from: string
			table: string
			to: string
		}[]
		const byId = new Map<
			number,
			{ columns: string[]; referencesTable: string; referencesColumns: string[] }
		>()
		for (const r of rows) {
			let g = byId.get(Number(r.id))
			if (!g) {
				g = { columns: [], referencesTable: r.table, referencesColumns: [] }
				byId.set(Number(r.id), g)
			}
			g.columns.push(r.from)
			g.referencesColumns.push(r.to)
		}
		return [...byId.values()]
	}
	const rows = pgRows<{ con: string; col: string; rtable: string; rcol: string }>(
		await knex.raw(
			`select tc.constraint_name as con, kcu.column_name as col, ccu.table_name as rtable, ccu.column_name as rcol from information_schema.table_constraints tc join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema where tc.constraint_type = 'FOREIGN KEY' and tc.table_name = ? order by tc.constraint_name, kcu.ordinal_position`,
			[table]
		)
	)
	const byCon = new Map<
		string,
		{ columns: string[]; referencesTable: string; referencesColumns: string[] }
	>()
	for (const r of rows) {
		let g = byCon.get(r.con)
		if (!g) {
			g = { columns: [], referencesTable: r.rtable, referencesColumns: [] }
			byCon.set(r.con, g)
		}
		g.columns.push(r.col)
		g.referencesColumns.push(r.rcol)
	}
	return [...byCon.values()]
}
export async function inspectCacheSchema(
	knex: Knex,
	descriptor: CacheSyncStoreDescriptor
): Promise<EffectiveCacheSchema> {
	validateCacheSyncDescriptor(descriptor)
	const dialect = cacheDialect(knex)
	const tables = new Map<
		string,
		CacheSyncTableDescriptor & { columnTypes: Record<string, string> }
	>()
	for (const t of descriptor.tables) {
		assertCacheIdentifier(t.table, 'table')
		for (const c of t.keyColumns) assertCacheIdentifier(c, 'key column')
		const cols = await columnInfo(knex, dialect, t.table)
		if (cols.length === 0) throw new Error(`cache tracking: table '${t.table}' does not exist.`)
		const byName = new Map(cols.map((c) => [c.name, c]))
		for (const kc of t.keyColumns)
			if (!byName.has(kc))
				throw new Error(`cache tracking: table '${t.table}' has no key column '${kc}'.`)
		const pkCols = cols
			.filter((c) => c.pk > 0)
			.map((c) => c.name)
			.sort()
		const wantPk = [...t.keyColumns].sort()
		if (JSON.stringify(pkCols) !== JSON.stringify(wantPk))
			throw new Error(
				`cache tracking: table '${t.table}' primary key (${pkCols.join(', ') || 'none'}) does not match declared key columns (${t.keyColumns.join(', ')}); cacheability requires a stable primary key.`
			)
		if (t.generatedKeyColumn) {
			const gc = byName.get(t.generatedKeyColumn) as ColInfo
			let ok = dialect === 'sqlite' && /int/i.test(gc.type) && gc.pk > 0
			if (dialect === 'pg') {
				ok = !!gc.dflt && /nextval/i.test(String(gc.dflt))
				if (!ok) {
					const r = (await knex.raw(
						`select is_identity as ident from information_schema.columns where table_name = ? and column_name = ?`,
						[t.table, t.generatedKeyColumn]
					)) as { ident: string }[]
					ok = r[0]?.ident === 'YES'
				}
			}
			if (!ok)
				throw new Error(
					`cache tracking: generated key '${t.generatedKeyColumn}' on '${t.table}' is not a server-generated identity (sqlite INTEGER PRIMARY KEY or pg serial/identity).`
				)
		}
		const discovered = await foreignKeys(knex, dialect, t.table)
		const columnTypes: Record<string, string> = {}
		for (const c of cols) columnTypes[c.name] = c.type
		tables.set(t.table, {
			...t,
			foreignKeys: (t.foreignKeys ?? []).length > 0 ? t.foreignKeys : discovered,
			columnTypes,
		})
	}
	const effective: CacheSyncStoreDescriptor = {
		...descriptor,
		tables: descriptor.tables.map((t) => ({
			...t,
			foreignKeys: (tables.get(t.table) as CacheSyncTableDescriptor).foreignKeys,
		})),
	}
	return { descriptor: effective, tables }
}
function pgTypeFor(sqliteType: string, pgType: string): string {
	const t = (pgType || sqliteType).toLowerCase()
	if (t.includes('bigint')) return 'bigint'
	if (t.includes('int')) return 'integer'
	if (t.includes('bool')) return 'boolean'
	if (t.includes('double') || t.includes('real')) return 'double precision'
	if (t.includes('numeric') || t.includes('decimal')) return 'numeric'
	return 'text'
}
function sqliteTypeFor(type: string): string {
	const t = type.toLowerCase()
	if (t.includes('int')) return 'INTEGER'
	if (t.includes('real') || t.includes('floa') || t.includes('doub')) return 'REAL'
	return 'TEXT'
}
function keyColumnDefs(
	t: CacheSyncTableDescriptor & { columnTypes: Record<string, string> },
	dialect: CacheDialect
): string {
	return t.keyColumns
		.map(
			(c) =>
				`"${c}" ${dialect === 'pg' ? pgTypeFor(t.columnTypes[c] ?? '', t.columnTypes[c] ?? '') : sqliteTypeFor(t.columnTypes[c] ?? '')} NOT NULL`
		)
		.join(', ')
}
function clockAdvanceSql(dialect: CacheDialect, _storeId: string): string {
	if (dialect === 'pg')
		return `UPDATE ${CACHE_CLOCK_TABLE} SET seq = seq + 1 WHERE store_id = ? RETURNING seq`
	return `UPDATE ${CACHE_CLOCK_TABLE} SET seq = seq + 1 WHERE store_id = ?`
}
export function cacheClockAdvanceSql(dialect: CacheDialect, storeId: string): string {
	void storeId
	return clockAdvanceSql(dialect, storeId)
}
function triggerSqlite(t: CacheSyncTableDescriptor, storeId: string): string[] {
	const meta = metaTable(t.table)
	const cols = t.keyColumns.map((c) => `"${c}"`).join(', ')
	const newCols = t.keyColumns.map((c) => `NEW."${c}"`).join(', ')
	const oldCols = t.keyColumns.map((c) => `OLD."${c}"`).join(', ')
	// SQLite triggers cannot declare variables; use a per-statement temp via clock row read in the upsert.
	const tick2 = `UPDATE ${CACHE_CLOCK_TABLE} SET seq = seq + 1 WHERE store_id = '${storeId.replace(/'/g, "''")}'`
	return [
		`CREATE TRIGGER IF NOT EXISTS "${meta}_ai" AFTER INSERT ON "${t.table}" BEGIN
			${tick2};
			INSERT INTO ${meta} (${cols}, seq, deleted, creation_request_id, namespace, fingerprint) VALUES (${newCols}, (SELECT seq FROM ${CACHE_CLOCK_TABLE} WHERE store_id = '${storeId.replace(/'/g, "''")}'), 0, NULL, NULL, NULL)
			ON CONFLICT(${cols}) DO UPDATE SET seq = excluded.seq, deleted = 0;
		END`,
		`CREATE TRIGGER IF NOT EXISTS "${meta}_au" AFTER UPDATE ON "${t.table}" BEGIN
			${tick2};
			INSERT INTO ${meta} (${cols}, seq, deleted, creation_request_id, namespace, fingerprint) VALUES (${newCols}, (SELECT seq FROM ${CACHE_CLOCK_TABLE} WHERE store_id = '${storeId.replace(/'/g, "''")}'), 0, NULL, NULL, NULL)
			ON CONFLICT(${cols}) DO UPDATE SET seq = excluded.seq, deleted = 0;
		END`,
		`CREATE TRIGGER IF NOT EXISTS "${meta}_ad" AFTER DELETE ON "${t.table}" BEGIN
			${tick2};
			INSERT INTO ${meta} (${cols}, seq, deleted, creation_request_id, namespace, fingerprint) VALUES (${oldCols}, (SELECT seq FROM ${CACHE_CLOCK_TABLE} WHERE store_id = '${storeId.replace(/'/g, "''")}'), 1, NULL, NULL, NULL)
			ON CONFLICT(${cols}) DO UPDATE SET seq = excluded.seq, deleted = 1;
		END`,
	]
}
function triggerPg(t: CacheSyncTableDescriptor, storeId: string): string[] {
	const meta = metaTable(t.table)
	const fname = `_linq_cache_fn_${t.table}`
	const cols = t.keyColumns.map((c) => `"${c}"`).join(', ')
	const newVals = t.keyColumns.map((c) => `NEW."${c}"`).join(', ')
	const oldVals = t.keyColumns.map((c) => `OLD."${c}"`).join(', ')
	const pkEqNew = t.keyColumns.map((c) => `"${c}"`).join(', ')
	const updSet = t.keyColumns.map((c) => `"${c}" = EXCLUDED."${c}"`).join(', ')
	void pkEqNew
	void updSet
	const fn = `CREATE OR REPLACE FUNCTION ${fname}() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_seq bigint;
BEGIN
  PERFORM 1 FROM ${CACHE_CLOCK_TABLE} WHERE store_id = '${storeId.replace(/'/g, "''")}' FOR UPDATE;
  UPDATE ${CACHE_CLOCK_TABLE} SET seq = seq + 1 WHERE store_id = '${storeId.replace(/'/g, "''")}' RETURNING seq INTO v_seq;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO ${meta} (${cols}, seq, deleted) VALUES (${oldVals}, v_seq, true)
    ON CONFLICT (${cols}) DO UPDATE SET seq = EXCLUDED.seq, deleted = true;
    RETURN OLD;
  END IF;
  INSERT INTO ${meta} (${cols}, seq, deleted) VALUES (${newVals}, v_seq, false)
  ON CONFLICT (${cols}) DO UPDATE SET seq = EXCLUDED.seq, deleted = false;
  RETURN NEW;
END $$`
	return [
		fn,
		`DROP TRIGGER IF EXISTS "${meta}_trk" ON "${t.table}"`,
		`CREATE TRIGGER "${meta}_trk" BEFORE INSERT OR UPDATE OR DELETE ON "${t.table}" FOR EACH ROW EXECUTE FUNCTION ${fname}()`,
	]
}
export interface CacheSetupResult {
	descriptor: CacheSyncStoreDescriptor
	authGeneration: string
	retention: CacheSyncRetentionPolicy
	replayEpoch: number
}
export function resolveAuth(g: CacheSetupOptions | string | undefined): string {
	if (typeof g === 'string') return g
	const a = g?.authGeneration
	return typeof a === 'function' ? a() : (a ?? 'default')
}
export async function setupCacheTracking(
	knex: Knex,
	descriptor: CacheSyncStoreDescriptor,
	options?: CacheSetupOptions
): Promise<CacheSetupResult> {
	const dialect = cacheDialect(knex)
	const eff = await inspectCacheSchema(knex, descriptor)
	const storeId = descriptor.storeId
	const ns = options?.namespace ?? 'default'
	const stmts: string[] = []
	stmts.push(
		`CREATE TABLE IF NOT EXISTS ${CACHE_CLOCK_TABLE} (store_id ${dialect === 'pg' ? 'text' : 'TEXT'} PRIMARY KEY, seq bigint NOT NULL DEFAULT 0)`
	)
	stmts.push(
		dialect === 'pg'
			? `CREATE TABLE IF NOT EXISTS ${CACHE_STORE_TABLE} (store_id text PRIMARY KEY, schema_generation text NOT NULL, retention_epoch bigint NOT NULL DEFAULT 0, oldest_boundary bigint NOT NULL DEFAULT 0, replay_epoch bigint NOT NULL DEFAULT 0, installed_at text)`
			: `CREATE TABLE IF NOT EXISTS ${CACHE_STORE_TABLE} (store_id TEXT PRIMARY KEY, schema_generation TEXT NOT NULL, retention_epoch INTEGER NOT NULL DEFAULT 0, oldest_boundary INTEGER NOT NULL DEFAULT 0, replay_epoch INTEGER NOT NULL DEFAULT 0, installed_at TEXT)`
	)
	stmts.push(
		dialect === 'pg'
			? `CREATE TABLE IF NOT EXISTS ${CACHE_BATCH_RECEIPT_TABLE} (namespace text NOT NULL, store_id text NOT NULL, batch_request_id text NOT NULL, schema_generation text NOT NULL, fingerprint text NOT NULL, replay_epoch bigint NOT NULL, result_json text NOT NULL, created_seq bigint NOT NULL DEFAULT 0, PRIMARY KEY (namespace, store_id, batch_request_id))`
			: `CREATE TABLE IF NOT EXISTS ${CACHE_BATCH_RECEIPT_TABLE} (namespace TEXT NOT NULL, store_id TEXT NOT NULL, batch_request_id TEXT NOT NULL, schema_generation TEXT NOT NULL, fingerprint TEXT NOT NULL, replay_epoch INTEGER NOT NULL, result_json TEXT NOT NULL, created_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (namespace, store_id, batch_request_id))`
	)
	stmts.push(
		dialect === 'pg'
			? `CREATE TABLE IF NOT EXISTS ${CACHE_RECEIPT_TABLE} (namespace text NOT NULL, table_name text NOT NULL, creation_request_id text NOT NULL, server_key_json text NOT NULL, fingerprint text NOT NULL, seq bigint NOT NULL, deleted_at_seq bigint, PRIMARY KEY (namespace, table_name, creation_request_id))`
			: `CREATE TABLE IF NOT EXISTS ${CACHE_RECEIPT_TABLE} (namespace TEXT NOT NULL, table_name TEXT NOT NULL, creation_request_id TEXT NOT NULL, server_key_json TEXT NOT NULL, fingerprint TEXT NOT NULL, seq INTEGER NOT NULL, deleted_at_seq INTEGER, PRIMARY KEY (namespace, table_name, creation_request_id))`
	)
	for (const t of eff.tables.values()) {
		const meta = metaTable(t.table)
		const keyDefs = keyColumnDefs(t, dialect)
		const intType = dialect === 'pg' ? 'bigint' : 'INTEGER'
		const textType = dialect === 'pg' ? 'text' : 'TEXT'
		stmts.push(
			`CREATE TABLE IF NOT EXISTS ${meta} (${keyDefs}, seq ${intType} NOT NULL, deleted ${dialect === 'pg' ? 'boolean NOT NULL DEFAULT false' : 'INTEGER NOT NULL DEFAULT 0'}, creation_request_id ${textType}, namespace ${textType}, fingerprint ${textType}, PRIMARY KEY (${t.keyColumns.map((c) => `"${c}"`).join(', ')}))`
		)
	}
	const run = async (trx: Knex.Transaction): Promise<CacheSyncRetentionPolicy> => {
		await migrateCacheTracking(trx as unknown as Knex)
		for (const s of stmts) await trx.raw(s)
		await trx.raw(
			`INSERT INTO ${CACHE_CLOCK_TABLE} (store_id, seq) VALUES (?, 0) ON CONFLICT (store_id) DO NOTHING`,
			[storeId]
		)
		// Bootstrap existing rows under a write lock acquired before triggers
		// exist: take the clock row exclusively, stamp every row, then enable.
		if (dialect === 'pg')
			await trx.raw(`SELECT 1 FROM ${CACHE_CLOCK_TABLE} WHERE store_id = ? FOR UPDATE`, [storeId])
		const clockRow = (await trx(CACHE_CLOCK_TABLE).where('store_id', storeId).first()) as
			| { seq: number }
			| undefined
		let seq = Number(clockRow?.seq ?? 0)
		for (const t of eff.tables.values()) {
			const meta = metaTable(t.table)
			const rows = (await trx(t.table).select(t.keyColumns)) as Record<string, unknown>[]
			const existing = (await trx(meta).select('*')) as Record<string, unknown>[]
			const have = new Set(existing.map((r) => JSON.stringify(t.keyColumns.map((c) => r[c]))))
			for (const row of rows) {
				const keyJson = JSON.stringify(t.keyColumns.map((c) => row[c]))
				if (have.has(keyJson)) continue
				seq++
				const ins: Record<string, unknown> = { seq, deleted: dialect === 'pg' ? false : 0 }
				for (const c of t.keyColumns) ins[c] = row[c]
				await trx(meta).insert(ins)
			}
			await trx.raw(`UPDATE ${CACHE_CLOCK_TABLE} SET seq = ? WHERE store_id = ?`, [seq, storeId])
		}
		for (const t of eff.descriptor.tables) {
			const trgs = dialect === 'pg' ? triggerPg(t, storeId) : triggerSqlite(t, storeId)
			for (const s of trgs) await trx.raw(s)
		}
		const existingStore = (await trx(CACHE_STORE_TABLE).where('store_id', storeId).first()) as
			| { schema_generation: string; retention_epoch: number; oldest_boundary: number }
			| undefined
		if (!existingStore) {
			await trx(CACHE_STORE_TABLE).insert({
				store_id: storeId,
				schema_generation: descriptor.schemaGeneration,
				retention_epoch: 0,
				oldest_boundary: 0,
				installed_at: new Date().toISOString(),
			})
		} else if (existingStore.schema_generation !== descriptor.schemaGeneration) {
			await trx(CACHE_STORE_TABLE)
				.where('store_id', storeId)
				.update({ schema_generation: descriptor.schemaGeneration })
			await trx.raw(`UPDATE ${CACHE_CLOCK_TABLE} SET seq = seq + 1 WHERE store_id = ?`, [storeId])
		}
		const fin = (await trx(CACHE_STORE_TABLE).where('store_id', storeId).first()) as {
			retention_epoch: number
			oldest_boundary: number
			replay_epoch?: number
		}
		void ns
		return {
			retentionEpoch: Number(fin.retention_epoch ?? 0),
			oldestCursorBoundary: Number(fin.oldest_boundary ?? 0),
			replayEpoch: Number(fin.replay_epoch ?? 0),
		} as CacheSyncRetentionPolicy & { replayEpoch: number }
	}
	const retention = await knex.transaction(async (trx) => run(trx as Knex.Transaction))
	return {
		descriptor: eff.descriptor,
		authGeneration: resolveAuth(options),
		retention,
		replayEpoch: Number((retention as unknown as { replayEpoch?: number }).replayEpoch ?? 0),
	}
}
export async function describeCacheStore(
	knex: Knex,
	descriptor: CacheSyncStoreDescriptor,
	options?: CacheSetupOptions
): Promise<CacheSyncDescribeResult> {
	const dialect = cacheDialect(knex)
	void dialect
	let installed: CacheSyncRetentionPolicy | null = null
	let replayEpochNow = 0
	try {
		const row = (await knex(CACHE_STORE_TABLE).where('store_id', descriptor.storeId).first()) as
			| { retention_epoch: number; oldest_boundary: number; replay_epoch?: number }
			| undefined
		replayEpochNow = Number(row?.replay_epoch ?? 0)
		if (row)
			installed = {
				retentionEpoch: Number(row.retention_epoch ?? 0),
				oldestCursorBoundary: Number(row.oldest_boundary ?? 0),
			}
	} catch {
		installed = null
	}
	let effTables = descriptor.tables
	try {
		effTables = (await inspectCacheSchema(knex, descriptor)).descriptor.tables
	} catch {
		/* not installed or invalid: report declared tables, cacheable=false */
	}
	return {
		storeId: descriptor.storeId,
		schemaGeneration: descriptor.schemaGeneration,
		cacheable: installed != null,
		tables: effTables.map((t) => ({ ...t, installed: installed != null })),
		retention: installed ?? undefined,
		authGeneration: resolveAuth(options),
		...(installed
			? {
					replay: {
						supported: true as const,
						replayEpoch: Number(replayEpochNow),
						replayToken: `rpe-${Number(replayEpochNow)}`,
						retentionEpoch: installed.retentionEpoch,
						windowEpochs: options?.replayWindowEpochs ?? 1,
					},
				}
			: {}),
	}
}
