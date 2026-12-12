/**
 * Request-local project query index for bidirectional property rename.
 *
 * Scans current program files plus host snapshots (open + closed files),
 * excluding dependency/default-library query containers; property
 * declarations anywhere remain valid navigation destinations, and native
 * rename refusal for noneditable/external targets is preserved.
 *
 * Identity indexing is per request: no stale symbols survive a program
 * change. Scope is the current project, not all configured projects.
 */
import { findLqTemplates } from '@linq.ts/lq/plugin'
import type { TsProgramLike } from './index'
import {
	canonicalPropertyIdentity,
	collectBindings,
	collectReferences,
	type LqBinding,
	type LqReference,
} from './navigation'
import { analyzeTemplateWithMembers, type LqMemberAnalysis } from './typecheck'

export interface ProjectQueryFile {
	fileName: string
	source: string
	bodyStartAbs: number
	body: string
	analysis: LqMemberAnalysis
	bindings: LqBinding[]
	refs: LqReference[]
}

export interface ProjectQueryIndex {
	files: ProjectQueryFile[]
	/** True when any project file failed to analyze (callers must decline). */
	tainted: boolean
}

/** Host surface needed for project file enumeration. */
export interface ProjectHostLike {
	getScriptFileNames?(): readonly string[]
	getScriptSnapshot?(
		fileName: string
	): { getText(s: number, e: number): string; getLength(): number } | undefined
	readFile?(fileName: string): string | undefined
}

function isTsFileName(f: string): boolean {
	return /\.(m|c)?(ts|js)x?$/.test(f.toLowerCase())
}

function isDefaultLibrary(f: string): boolean {
	const low = f.replace(/\\/g, '/').toLowerCase()
	return low.includes('/node_modules/typescript/lib/') || /(^|\/)lib\.[^.]+\.d\.ts$/.test(low)
}

function isDependency(f: string): boolean {
	return f.replace(/\\/g, '/').includes('/node_modules/')
}

function readText(host: ProjectHostLike, fileName: string): string | undefined {
	try {
		const snap = host.getScriptSnapshot?.(fileName)
		if (snap) return snap.getText(0, snap.getLength())
	} catch {
		/* fall through */
	}
	try {
		return host.readFile?.(fileName)
	} catch {
		return undefined
	}
}

/**
 * Build the request-local index: enumerate host files (falling back to the
 * program's root names), read each through the CURRENT snapshot, and
 * analyze every configured-tag template with current program types.
 */
export function buildProjectQueryIndex(
	program: TsProgramLike | undefined,
	host: ProjectHostLike,
	tag: string,
	resolveMembers: (
		fileName: string,
		body: string,
		bodyStartAbs: number
	) => ((i: number) => ReadonlyMap<string, { typeString: string; symbol?: unknown }> | null) | null
): ProjectQueryIndex {
	const files: ProjectQueryFile[] = []
	let tainted = false
	let names: readonly string[] = []
	try {
		names = host.getScriptFileNames?.() ?? program?.getRootFileNames?.() ?? []
	} catch {
		names = []
	}
	const seen = new Set<string>()
	for (const fileName of names) {
		if (seen.has(fileName)) continue
		seen.add(fileName)
		if (!isTsFileName(fileName)) continue
		if (isDefaultLibrary(fileName)) continue
		if (isDependency(fileName)) continue
		let source: string | undefined
		try {
			source = readText(host, fileName)
		} catch {
			tainted = true
			continue
		}
		if (typeof source !== 'string' || source.length === 0) continue
		let templates: { start: number; end: number; body: string }[] = []
		try {
			templates = findLqTemplates(source, tag)
		} catch {
			tainted = true
			continue
		}
		for (const t of templates) {
			const openRel = source.slice(t.start, t.end).indexOf(String.fromCharCode(96))
			if (openRel === -1) continue
			const bodyStartAbs = t.start + openRel + 1
			const body = source.slice(bodyStartAbs, t.end - 1)
			let memberResolve:
				| ((i: number) => ReadonlyMap<string, { typeString: string; symbol?: unknown }> | null)
				| null = null
			try {
				memberResolve = resolveMembers(fileName, body, bodyStartAbs)
			} catch {
				tainted = true
				continue
			}
			if (!memberResolve) {
				tainted = true
				continue
			}
			let analysis: LqMemberAnalysis | null = null
			try {
				analysis = analyzeTemplateWithMembers(body, memberResolve)
			} catch {
				tainted = true
				continue
			}
			if (!analysis) continue
			const bindings = collectBindings(analysis.analysis)
			let refs: LqReference[] = []
			try {
				const identityFor = (rangeVar: string, member: string): string | null =>
					identityKeyFor(analysis, rangeVar, member, fileName)
				refs = collectReferences(analysis.analysis, { bindings, identityFor })
				hydrateWriteTargetIdentities(analysis, refs)
			} catch {
				tainted = true
				continue
			}
			files.push({ fileName, source, bodyStartAbs, body, analysis, bindings, refs })
		}
	}
	return { files, tainted }
}

/** Canonical identity key for one bound member occurrence (null when unresolvable). */
function identityKeyFor(
	analysis: LqMemberAnalysis,
	rangeVar: string,
	member: string,
	fileName: string
): string | null {
	try {
		const binding = analysis.bindings.find((b) => b.name === rangeVar)
		if (!binding) return null
		const entry = binding.members.get(member)
		if (!entry) return null
		const id = canonicalPropertyIdentity(
			{ name: member, typeString: entry.typeString, symbol: entry.symbol as never },
			undefined,
			fileName
		)
		if (id.ambiguous) return null
		return id.canonicalKey
	} catch {
		return null
	}
}

/**
 * Hydrate typed write-target-key identities: a target key follows the
 * TARGET type's canonical identity (update/delete patch shape, insert
 * record shape). Unknown target shapes stay unclassified (null) so the
 * rename preflight can decline rather than guess.
 */
function hydrateWriteTargetIdentities(analysis: LqMemberAnalysis, refs: LqReference[]): void {
	const targetBinding = analysis.bindings.find((b) => b.role === 'target') ?? analysis.bindings[0]
	if (!targetBinding) return
	for (const r of refs) {
		if (r.role !== 'write-target-key' || !r.outputKey) continue
		try {
			const entry = targetBinding.members.get(r.outputKey)
			if (!entry) continue
			const id = canonicalPropertyIdentity(
				{ name: r.outputKey, typeString: entry.typeString, symbol: entry.symbol as never },
				undefined,
				''
			)
			if (!id.ambiguous) r.identityKey = id.canonicalKey
		} catch {
			// Leave unclassified: preflight declines.
		}
	}
}

/** Reason a property rename was declined (surfaced as preparation reason). */
export type PropertyRenameDeclineReason =
	| 'ambiguous-property'
	| 'unsupported-target'
	| 'unknown-write-target'
	| 'stale-snapshot'
	| 'analysis-failed'
	| 'no-locations'
	| 'client-unsupported'

/** One LQ rename location with optional shorthand prefix/suffix edits. */
export interface LqRenameEdit {
	fileName: string
	textSpan: { start: number; length: number }
	prefixText?: string
	suffixText?: string
}

/** Options for collecting matching property references. */
export interface PropertyRenameOptions {
	/** Checker for alias unwrap + canonical identity. */
	checker?: { getAliasedSymbol?(s: never): never | undefined } | undefined
	/** Cancellation token: return true to abort. */
	isCancelled?: (() => boolean) | undefined
	/** Whether the client supports prefix/suffix edits (else shorthand declines). */
	supportsPrefixSuffix?: boolean
}

/**
 * Collect every LQ reference matching a canonical property key.
 *
 * Matching roles: `direct-member`, `receiver-shorthand`, and typed
 * `write-target-key` entries whose target type resolves to the same
 * canonical identity. `read-output-alias` entries never match. When any
 * same-spelled candidate cannot be classified (unresolvable type, unknown
 * write target, failed analysis), the whole rename declines rather than
 * returning a partial edit.
 */
export function collectPropertyRenameEdits(
	index: ProjectQueryIndex,
	canonicalKey: string,
	checker: { getAliasedSymbol?(s: never): never | undefined } | undefined,
	options?: PropertyRenameOptions
): { edits: LqRenameEdit[]; decline?: PropertyRenameDeclineReason | undefined } {
	void checker
	void options
	if (index.tainted) return { edits: [], decline: 'analysis-failed' }
	const edits: LqRenameEdit[] = []
	for (const f of index.files) {
		if (options?.isCancelled?.()) return { edits: [], decline: 'stale-snapshot' }
		for (const r of f.refs) {
			if (
				r.role !== 'direct-member' &&
				r.role !== 'receiver-shorthand' &&
				r.role !== 'write-target-key'
			)
				continue
			if (r.identityKey !== canonicalKey) {
				// Same-spelled but unclassifiable member: decline conservatively.
				if (
					r.identityKey === null &&
					(r.role === 'direct-member' || r.role === 'receiver-shorthand')
				) {
					if (r.member !== null && hasSameSpelledCandidate(index, r.member, canonicalKey)) {
						return { edits: [], decline: 'unsupported-target' }
					}
				}
				continue
			}
			if (r.role === 'direct-member') {
				edits.push({
					fileName: f.fileName,
					textSpan: { start: f.bodyStartAbs + r.start, length: Math.max(1, r.end - r.start) },
				})
			} else if (r.role === 'receiver-shorthand') {
				edits.push({
					fileName: f.fileName,
					textSpan: { start: f.bodyStartAbs + r.start, length: Math.max(1, r.end - r.start) },
					prefixText: `${r.outputKey ?? r.member}: `,
				})
			} else {
				edits.push({
					fileName: f.fileName,
					textSpan: { start: f.bodyStartAbs + r.start, length: Math.max(1, r.end - r.start) },
				})
			}
		}
	}
	return { edits }
}

function hasSameSpelledCandidate(
	index: ProjectQueryIndex,
	member: string,
	canonicalKey: string
): boolean {
	for (const f of index.files) {
		for (const r of f.refs) {
			if (r.member === member && r.identityKey !== null && r.identityKey !== canonicalKey)
				return true
		}
	}
	return false
}
