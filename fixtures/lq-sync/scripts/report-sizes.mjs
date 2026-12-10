import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

// Size ceilings (raw + gzip bytes) for the slim sync bundle. Bump only with
// a recorded reason — the point of the fixture is to keep sync sugar cheap.
// Baselines after the sync-read-entry split:
// - read-only default (`src/main.ts`): bundle.js 39721 raw / 10732 gzip,
//   bundle.min.js 15706 raw / 4595 gzip (sync `from` yields `DirectQueryable`
//   views; CUD machinery arrives only via the `mem-cud` opt-in).
// - `+mem-cud` variant (`src/main-cud.ts`): bundle.js 72824 raw / 18940 gzip,
//   bundle.min.js 28980 raw / 8015 gzip (~10% headroom below). Carries the
//   pre-split full-sync numbers (74214 / 18097, 33012 / 8403 at the
//   slim-sync-bundle baseline).
// - no-opt-in verbs control (`src/main-cud-oops.ts`): bundle-cud-oops.js
//   42946 raw / 11358 gzip, bundle-cud-oops.min.js 17014 raw / 4839 gzip
//   (~10% headroom below). Same verbs shape as `+mem-cud` but WITHOUT the
//   opt-in import: must stay CUD-free and throw at execution.
const CEILINGS = {
	'dist/bundle.js': { raw: 44000, gzip: 11900 },
	'dist/bundle.min.js': { raw: 17500, gzip: 5100 },
	'dist/bundle-cud.js': { raw: 81000, gzip: 21000 },
	'dist/bundle-cud.min.js': { raw: 32000, gzip: 8900 },
	'dist/bundle-cud-oops.js': { raw: 47300, gzip: 12500 },
	'dist/bundle-cud-oops.min.js': { raw: 18800, gzip: 5400 },
}

// In-memory CUD machinery that the read-only default bundle must never
// contain (plain bundle — minified renames identifiers, checked separately).
// `Sync*` names are stripped first so `SyncWriteOnlyQueryable` etc. don't
// false-positive on the read-only shell guards.
const CUD_MARKERS = [
	'ATableBase',
	'AQueryTable',
	'installForwardingStubs',
	'runDirectSync',
	'runDirect',
	'arrayDirectHandlers',
	'setDirectHandlers',
	'planMerge',
	'planDeleteFrom',
	'applyArrayMerge',
	'applyArrayDeleteFrom',
	'applySetMerge',
	'applySetDeleteFrom',
	'materializeMergeSourceSync',
	'assertSingle',
	'SyncWriteOnlyQueryable',
	'writeOptionsSync',
	'constructLqEmitWriteSync',
	'assertLqWriteTarget',
	'readLqEmitSource',
]

// Async-stack markers that must never appear in either bundle (plain or
// minified — minification keeps these identifiers). `Sync*` names are
// stripped first so `SyncWriteOnlyQueryable` etc. don't false-positive.
const ASYNC_MARKERS = [
	'MemQueryable',
	'MemStore',
	'MemTable',
	'MemTransaction',
	'BoundTable',
	'runTransaction',
	'materializeMergeSource(',
	'runArrayMerge(',
	'runSetMerge(',
	'runArrayDeleteFrom(',
	'runSetDeleteFrom(',
	'joinPending',
	'WriteOnlyQueryable',
	'pending promise',
	'constructLqEmitWrite(',
]

// CUD-bearing outputs (`+mem-cud` variant): every CUD marker must be present —
// guards the `sideEffects: false` + bare-import retention. `min: true`
// markers survive terser verbatim (checked in both plain and `.min.js`);
// class/function names terser renames get `min: false` (checked only in the
// unminified bundle — the min bundle's execution tests cover behavior).
const CUD_PRESENT = [
	{ name: 'constructLqEmitWriteSync', min: true },
	{ name: 'assertLqWriteTarget', min: true },
	{ name: 'runDirectSync', min: false },
	{ name: 'planMerge', min: false },
	{ name: 'SyncWriteOnlyQueryable', min: false },
]

function stripSyncNames(code) {
	return code.replace(/Sync(?:MemStore|MemTable|WriteOnlyQueryable)/g, '')
}

function stripComments(code) {
	return code
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/(^|[^\S\n])\/\/[^\n]*/g, '$1')
}

function stripGuardNames(code) {
	// `isWriteOnlyQueryable`/`assertReadableQueryable` guards are sync-safe
	// (used by the sync path); only the async *class* must be absent.
	return code.replace(/\b(?:isWriteOnlyQueryable|assertReadableQueryable)\b/g, '')
}

const check = process.argv.includes('--check')
let failed = false

for (const file of Object.keys(CEILINGS)) {
	const raw = readFileSync(file)
	const gz = gzipSync(raw)
	const { raw: maxRaw, gzip: maxGzip } = CEILINGS[file]
	console.log(`${file}: ${raw.length} bytes (gzip ${gz.length} bytes)`)
	if (raw.length > maxRaw || gz.length > maxGzip) {
		console.error(
			`  OVER CEILING (max raw ${maxRaw}, max gzip ${maxGzip}) — ` +
				`record why the sync bundle grew before raising these.`
		)
		failed = true
	}
	const code = stripGuardNames(stripComments(stripSyncNames(raw.toString('utf8'))))
	for (const marker of ASYNC_MARKERS) {
		if (code.includes(marker)) {
			console.error(`  ASYNC MARKER PRESENT: ${marker}`)
			failed = true
		}
	}
	// Read-only default + no-opt-in verbs control: no CUD machinery.
	// `+mem-cud` variant: CUD present (guards the `sideEffects: false` +
	// bare-import retention).
	// `bundle-cud-oops` matches `-cud` by name but is the no-opt-in control:
	// route it to the read-only (absent-markers) branch explicitly.
	const isCud = file.includes('-cud') && !file.includes('-oops')
	const stripped = stripSyncNames(raw.toString('utf8'))
	if (!isCud) {
		for (const marker of CUD_MARKERS) {
			if (marker.startsWith('Sync') ? stripped.includes(marker) : code.includes(marker)) {
				console.error(`  CUD MARKER PRESENT (read-only bundle): ${marker}`)
				failed = true
			}
		}
	} else {
		const isMin = file.endsWith('.min.js')
		const codeForCud = stripGuardNames(stripComments(raw.toString('utf8')))
		for (const { name: marker, min } of CUD_PRESENT) {
			if (isMin && !min) continue
			// `code` has `Sync*` identifiers + guards stripped (async-marker
			// hygiene); the CUD-presence signal checks the un-stripped text —
			// a `sideEffects: false` drop of the bare `mem-cud` import would
			// remove the class itself, not just its name occurrences.
			const hay = marker.startsWith('Sync') ? codeForCud : code
			if (!hay.includes(marker)) {
				console.error(`  CUD MARKER ABSENT (+mem-cud bundle): ${marker}`)
				failed = true
			}
		}
	}
}

if (check && failed) process.exit(1)
if (!check && failed) process.exitCode = 1
