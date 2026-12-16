// HTTP execution: range-aware page traversal with exact counts.
//
// Each terminal performs fresh reads (headers are read per execution).
// Pages advance by the Content-Range interval actually returned — never by
// rows.length — so a server-capped short page is not mistaken for the end.
// Exhaustion is proven by an empty page, a 416 with matching */total
// metadata, or reaching a trustworthy total; anything else that needs
// another page requires configured unique tie-breakers.

import { type CompiledQuery, decodeRow } from './compile'
import { PostgrestPaginationError, PostgrestRequestError } from './errors'
import type { PostgrestFetch, PostgrestHeaders, PostgrestResponseLike } from './types'

export interface ExecutorConfig {
	baseUrl: string
	fetch: PostgrestFetch
	headers: () => PostgrestHeaders | Promise<PostgrestHeaders>
	pageSize: number
	maxPages: number
	signal?: AbortSignal
}

interface Page {
	rows: Record<string, unknown>[]
	from: number
	to: number
	total: number | null
	exhausted: boolean
}

interface RangeMeta {
	from: number
	to: number
	total: number | null
}

function parseContentRange(raw: string | null): RangeMeta | null {
	if (!raw) return null
	const m = /^\s*(\d+)-(\d+)\/(\d+|\*)\s*$/.exec(raw)
	if (m) {
		return {
			from: Number(m[1]),
			to: Number(m[2]),
			total: m[3] === '*' ? null : Number(m[3]),
		}
	}
	const star = /^\s*\*\/(\d+)\s*$/.exec(raw)
	if (star) return { from: 0, to: -1, total: Number(star[1]) }
	return null
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new Error('PostgREST request aborted.', { cause: signal.reason })
	}
}

function serviceError(status: number, code: string | null, message: string): PostgrestRequestError {
	return new PostgrestRequestError(status, code, message)
}

async function readError(resp: PostgrestResponseLike): Promise<PostgrestRequestError> {
	const text = await resp.text().catch(() => '')
	let code: string | null = null
	let message = text
	try {
		const j = JSON.parse(text) as Record<string, unknown>
		if (typeof j.code === 'string') code = j.code
		if (typeof j.message === 'string') message = j.message
		else if (typeof j.hint === 'string') message = j.hint
	} catch {
		/* keep raw text */
	}
	return serviceError(resp.status, code, message.slice(0, 500))
}

function rangeHeaderHint(): string {
	return (
		' The Content-Range response header is missing or unparseable: expose it to CORS clients ' +
		'(Access-Control-Expose-Headers: Content-Range) and request Prefer: count=exact so paging can be proven complete.'
	)
}

export class PostgrestExecutor {
	constructor(private readonly cfg: ExecutorConfig) {}

	private url(compiled: CompiledQuery, offset: number, limit: number | null): string {
		const base = this.cfg.baseUrl.replace(/\/+$/, '')
		const params: Array<readonly [string, string]> = [...compiled.params]
		if (limit !== null) params.push(['limit', String(limit)])
		params.push(['offset', String(offset)])
		const qs = new URLSearchParams(params.map(([k, v]) => [k, v])).toString()
		return `${base}/${encodeURIComponent(compiled.resource)}?${qs}`
	}

	private async request(
		compiled: CompiledQuery,
		offset: number,
		limit: number | null,
		exactCount: boolean
	): Promise<PostgrestResponseLike> {
		throwIfAborted(this.cfg.signal)
		const fresh = await this.cfg.headers()
		throwIfAborted(this.cfg.signal)
		const headers: Record<string, string> = {
			Accept: 'application/json',
			Range: `${offset}-${limit === null ? '' : offset + Math.max(limit, 1) - 1}`,
			...fresh,
		}
		if (exactCount) headers.Prefer = 'count=exact'
		return this.cfg.fetch(this.url(compiled, offset, limit), {
			method: 'GET',
			headers,
			signal: this.cfg.signal,
		})
	}

	private async fetchPage(
		compiled: CompiledQuery,
		offset: number,
		limit: number | null,
		exactCount: boolean,
		allow416Total: number | null
	): Promise<Page> {
		const resp = await this.request(compiled, offset, limit, exactCount)
		if (resp.status === 416) {
			const meta = parseContentRange(resp.headers.get('content-range'))
			const rows = await resp.text().catch(() => '[]')
			void rows
			if (meta && meta.total !== null && (allow416Total === null || meta.total === allow416Total)) {
				return { rows: [], from: offset, to: offset - 1, total: meta.total, exhausted: true }
			}
			throw serviceError(
				416,
				null,
				`PostgREST range ${offset}- is out of range and its Content-Range does not prove exhaustion for this read.` +
					rangeHeaderHint()
			)
		}
		if (!resp.ok) throw await readError(resp)
		const meta = parseContentRange(resp.headers.get('content-range'))
		const text = await resp.text()
		let parsed: unknown
		try {
			parsed = JSON.parse(text)
		} catch {
			throw new Error(
				`PostgREST response for '${compiled.resource}' is not valid JSON (HTTP ${resp.status}).`
			)
		}
		if (!Array.isArray(parsed)) {
			throw new Error(
				`PostgREST response for '${compiled.resource}' must be a JSON array of rows (HTTP ${resp.status}).`
			)
		}
		const rows = parsed as Record<string, unknown>[]
		return {
			rows,
			from: meta?.from ?? offset,
			to: meta?.to ?? offset + rows.length - 1,
			total: meta?.total ?? null,
			exhausted: meta === null && rows.length === 0,
		}
	}

	/**
	 * Fetch up to `needed` rows of the (already window-adjusted) query,
	 * traversing server-capped pages. `needed=null` reads to exhaustion.
	 * Yields raw rows; `onPage` counts fetched pages for the budget check.
	 */
	async *fetchRows(
		compiled: CompiledQuery,
		needed: number | null,
		startOffset: number
	): AsyncGenerator<Record<string, unknown>, void, void> {
		if (needed !== null && needed <= 0) return
		let offset = startOffset
		let remainingTotal = needed
		let knownTotal: number | null = null
		let trustedTotal = false
		let pages = 0
		for (;;) {
			throwIfAborted(this.cfg.signal)
			if (pages >= this.cfg.maxPages) {
				throw new PostgrestPaginationError(
					`PostgREST pagination exceeded the configured page budget (${this.cfg.maxPages} pages) for '${compiled.resource}'. Reduce the window or raise maxPages.`
				)
			}
			const limit =
				remainingTotal === null
					? this.cfg.pageSize
					: Math.max(1, Math.min(this.cfg.pageSize, remainingTotal))
			const page = await this.fetchPage(compiled, offset, limit, pages === 0, knownTotal)
			pages++
			const metaMissing = page.total === null && page.rows.length > 0 && !page.exhausted
			if (metaMissing && !trustedTotal) {
				// A body without range metadata cannot prove paging progress.
				// Only an empty page (handled below) proves exhaustion.
				if (page.rows.length > 0) {
					throw new PostgrestPaginationError(
						`PostgREST response for '${compiled.resource}' is missing Content-Range metadata; paged reads cannot be proven complete.${rangeHeaderHint()}`
					)
				}
			}
			if (page.total !== null) {
				knownTotal = page.total
				trustedTotal = true
			}
			const wantStop = remainingTotal !== null && page.rows.length >= remainingTotal
			for (const row of page.rows) {
				yield row
				if (remainingTotal !== null) {
					remainingTotal--
					if (remainingTotal <= 0) break
				}
			}
			if (remainingTotal !== null && remainingTotal <= 0) return
			if (page.exhausted || page.rows.length === 0) return
			const advancedTo = page.to + 1
			if (trustedTotal && knownTotal !== null && advancedTo >= knownTotal) return
			if (advancedTo <= offset) {
				throw new PostgrestPaginationError(
					`PostgREST pagination made no progress on '${compiled.resource}' (offset ${offset} returned range ${page.from}-${page.to}).`
				)
			}
			if (pages >= 1 && compiled.uniqueKeys.length === 0) {
				throw new PostgrestPaginationError(
					`PostgREST multi-page read on '${compiled.resource}' requires configured unique tie-breaker keys (resources.${compiled.resource}.uniqueKeys): without a deterministic order, later pages can duplicate or skip rows. Configure uniqueKeys or bound the read to one page.`
				)
			}
			offset = advancedTo
			void wantStop
		}
	}

	async toArray<T>(compiled: CompiledQuery): Promise<T[]> {
		const needed = compiled.take === null ? null : compiled.take
		const out: T[] = []
		for await (const raw of this.fetchRows(compiled, needed, compiled.skip)) {
			out.push(decodeRow<T>(raw, compiled))
		}
		return out
	}

	async *iterate<T>(compiled: CompiledQuery): AsyncGenerator<T, void, void> {
		const needed = compiled.take === null ? null : compiled.take
		for await (const raw of this.fetchRows(compiled, needed, compiled.skip)) {
			yield decodeRow<T>(raw, compiled)
		}
	}

	async count(compiled: CompiledQuery): Promise<number> {
		const page = await this.fetchPage(compiled, compiled.skip, null, true, null)
		if (page.total === null) {
			throw new PostgrestPaginationError(
				`PostgREST exact count for '${compiled.resource}' did not return a total in Content-Range; count=exact is required and missing totals are errors.${rangeHeaderHint()}`
			)
		}
		const remaining = Math.max(0, page.total - compiled.skip)
		return compiled.take === null ? remaining : Math.min(remaining, compiled.take)
	}

	async probe<T>(compiled: CompiledQuery, needed: number, startOffset: number): Promise<T[]> {
		const out: T[] = []
		for await (const raw of this.fetchRows(compiled, needed, startOffset)) {
			out.push(decodeRow<T>(raw, compiled))
			if (out.length >= needed) break
		}
		return out
	}
}
