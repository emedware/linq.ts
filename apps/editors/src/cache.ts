/**
 * Bounded reusable editor analysis caches (optimise-lq-langserv 3.1/3.2/3.6).
 *
 * Two lifetimes, both owned per plugin instance (per project):
 * - Syntax LRU: file/tag -> discovered templates + completed syntax
 *   diagnostics. Keyed by file identity, current text equality, and tag.
 * - Semantic entries: scoped to the current program identity plus a syntax
 *   entry. Replacing the program drops the previous semantic map.
 *
 * Limits: 64 syntax file/tag entries with an 8 MiB retained-source budget
 * (UTF-16 bytes); at most 64 semantic entries in the current generation.
 * Oversize files are processed request-locally. Only completed stages
 * publish entries; failures/cancellation never poison the cache.
 */
export interface LqPerfCounters {
	discovery: number
	parsing: number
	astLookup: number
	memberEnum: number
	memberRender: number
	validation: number
	projectIndex: number
	syntaxHit: number
	semanticHit: number
}
let activeCounters: LqPerfCounters | null = null
export function setPerfCounters(c: LqPerfCounters | null): void {
	activeCounters = c
}
export function getPerfCounters(): LqPerfCounters | null {
	return activeCounters
}
export function countPhase(phase: keyof LqPerfCounters, n = 1): void {
	if (activeCounters) activeCounters[phase] += n
}
export function createPerfCounters(): LqPerfCounters {
	return {
		discovery: 0,
		parsing: 0,
		astLookup: 0,
		memberEnum: 0,
		memberRender: 0,
		validation: 0,
		projectIndex: 0,
		syntaxHit: 0,
		semanticHit: 0,
	}
}
export const SYNTAX_LRU_LIMIT = 64
export const SYNTAX_BYTES_LIMIT = 8 * 1024 * 1024
export const SEMANTIC_ENTRY_LIMIT = 64
export interface SyntaxEntry {
	fileName: string
	tag: string
	source: string
	version: string | null
	templates: { start: number; end: number }[]
	syntaxDiagnostics: { start: number; end: number; message: string }[]
	bytes: number
}
export interface SemanticEntry {
	programId: string
	syntax: SyntaxEntry
	diagnostics: { start: number; end: number; message: string }[] | null
	complete: boolean
}
/** Per-project (per plugin instance) caches. Create one per `create()`. */
export class LqEditorCaches {
	private syntax = new Map<string, SyntaxEntry>()
	private syntaxBytes = 0
	private semantics = new Map<string, SemanticEntry>()
	private programId: string | null = null
	private key(fileName: string, tag: string): string {
		return `${fileName}\\0${tag}`
	}
	/** Current program identity; unknown hosts return null (request-local). */
	programIdentity(program: unknown): string | null {
		try {
			const p = program as { __lqProgramId?: unknown } | null
			if (!p || typeof p !== 'object') return null
			if (typeof p.__lqProgramId === 'string' && p.__lqProgramId.length > 0)
				return p.__lqProgramId as string
			return null
		} catch {
			return null
		}
	}
	getSyntax(
		fileName: string,
		tag: string,
		source: string,
		version: string | null
	): SyntaxEntry | null {
		const hit = this.syntax.get(this.key(fileName, tag))
		if (!hit) return null
		if (hit.source !== source) return null
		if (hit.version !== null && version !== null && hit.version !== version) return null
		this.syntax.delete(this.key(fileName, tag))
		this.syntax.set(this.key(fileName, tag), hit)
		countPhase('syntaxHit')
		return hit
	}
	putSyntax(entry: SyntaxEntry, version: string | null): void {
		if (entry.bytes > SYNTAX_BYTES_LIMIT) return
		const k = this.key(entry.fileName, entry.tag)
		const prev = this.syntax.get(k)
		if (prev) {
			this.syntaxBytes -= prev.bytes
			this.syntax.delete(k)
		}
		entry.version = version
		while (
			(this.syntax.size >= SYNTAX_LRU_LIMIT ||
				this.syntaxBytes + entry.bytes > SYNTAX_BYTES_LIMIT) &&
			this.syntax.size > 0
		) {
			const oldest = this.syntax.keys().next().value as string | undefined
			if (!oldest) break
			const ev = this.syntax.get(oldest)
			this.syntax.delete(oldest)
			if (ev) {
				this.syntaxBytes -= ev.bytes
				this.semantics.delete(oldest)
			}
		}
		this.syntax.set(k, entry)
		this.syntaxBytes += entry.bytes
	}
	isOversize(source: string): boolean {
		return source.length * 2 > SYNTAX_BYTES_LIMIT
	}
	getSemantic(fileName: string, tag: string, programId: string | null): SemanticEntry | null {
		if (!programId) return null
		if (this.programId !== null && this.programId !== programId) return null
		const hit = this.semantics.get(this.key(fileName, tag))
		if (!hit || !hit.complete || hit.programId !== programId) return null
		countPhase('semanticHit')
		return hit
	}
	putSemantic(fileName: string, tag: string, entry: SemanticEntry): void {
		const k = this.key(fileName, tag)
		if (this.programId !== null && this.programId !== entry.programId) this.semantics.clear()
		this.programId = entry.programId
		if (this.semantics.size >= SEMANTIC_ENTRY_LIMIT) {
			const oldest = this.semantics.keys().next().value as string | undefined
			if (oldest) this.semantics.delete(oldest)
		}
		this.semantics.set(k, entry)
	}
	noteProgram(programId: string | null): void {
		if (programId === null) {
			this.semantics.clear()
			this.programId = null
			return
		}
		if (this.programId !== null && this.programId !== programId) this.semantics.clear()
		this.programId = programId
	}
	clear(): void {
		this.syntax.clear()
		this.semantics.clear()
		this.syntaxBytes = 0
		this.programId = null
	}
	stats(): { syntaxEntries: number; syntaxBytes: number; semanticEntries: number } {
		return {
			syntaxEntries: this.syntax.size,
			syntaxBytes: this.syntaxBytes,
			semanticEntries: this.semantics.size,
		}
	}
}
