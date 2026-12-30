import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

// Size ceilings (raw + gzip bytes) for the sync bundles. Bump only with
// a recorded reason — the point of the fixture is to keep sync sugar cheap.
// Baselines after the sync-read-entry split:
// - base-only default (`src/main.ts`): `where`/`select` only, NO feature
//   imports. Must carry no optional implementation at all.
// - ordering-only (`src/main-order.ts`): `mem-order` injected, nothing else.
// - insert-only (`src/main-insert.ts`): `mem-insert` injected, no sibling
//   write planners and no optional reads.
// - combined (`src/main-combined.ts`): `mem-order` + `mem-group` +
//   `mem-insert` union; sibling families excluded.
// - full `mem` (`src/main-mem.ts`): every family enabled; reported
//   separately, never a ceiling for narrow bundles.
// - full-umbrella write (`src/main-cud.ts`): historical full-sync write
//   comparison through the `mem` umbrella.
// Rebased after 9ab8d6b (add-collection-membership): shared bind validation,
// array/Set snapshots, and callback isolation add ~2.45 kB minified even to
// base reads. Ceilings allow 3% over measured output, rounded up to 100 raw
// bytes / 50 gzip bytes. Feature-isolation assertions remain in force.
// Rebased after add-view-listeners: queryables now carry only a tiny lazy
// view link (symbol + raw source/operand refs) and writers publish committed
// signals through view-registry; metadata resolution lives solely in the
// optional watch entry. Read-only and narrow-write ceilings need no raise.
// Carry/mem/cud retain residual growth from lazy join/set/sequence operand
// composition and partial-write signaling, rebased with the same 3% policy.
const CEILINGS = {
	'dist/bundle.js': { raw: 34500, gzip: 10350 },
	'dist/bundle.min.js': { raw: 13700, gzip: 4300 },
	'dist/bundle-order.js': { raw: 38400, gzip: 11300 },
	'dist/bundle-order.min.js': { raw: 15100, gzip: 4750 },
	'dist/bundle-insert.js': { raw: 63200, gzip: 17900 },
	'dist/bundle-insert.min.js': { raw: 24200, gzip: 7300 },
	'dist/bundle-combined.js': { raw: 68400, gzip: 19150 },
	'dist/bundle-combined.min.js': { raw: 26400, gzip: 7950 },
	'dist/bundle-mem.js': { raw: 90200, gzip: 22350 },
	'dist/bundle-mem.min.js': { raw: 35700, gzip: 9550 },
	'dist/bundle-cud.js': { raw: 106100, gzip: 26800 },
	'dist/bundle-cud.min.js': { raw: 41300, gzip: 11050 },
	'dist/bundle-carry.js': { raw: 53300, gzip: 14500 },
	'dist/bundle-carry.min.js': { raw: 21800, gzip: 6600 },
	'dist/bundle-missing-read.js': { raw: 41600, gzip: 11950 },
	'dist/bundle-missing-read.min.js': { raw: 16200, gzip: 5050 },
	'dist/bundle-missing-write.js': { raw: 41700, gzip: 11950 },
	'dist/bundle-missing-write.min.js': { raw: 16200, gzip: 5050 },
}

// Write-bundle markers checked per entry above; this list fires for
// narrow bundles that install NO write plugin (base, ordering, all
// no-opt-in/missing controls). Write-enabled bundles (insert-only,
// combined, full umbrella) take the CUD_PRESENT branch instead —
// and the test file asserts per-family exclusion within them.
// In-memory CUD machinery that narrow no-plugin bundles must never contain
// (plain bundle — minified renames identifiers, checked separately).
// `Sync*` names are stripped first so `SyncWriteOnlyQueryable` etc. don't
// false-positive on the read-only shell guards.
const CUD_MARKERS = [
	'ATableBase',
	'AQueryTable',
	'installForwardingStubs',
	'runDirectInsert',
	'runDirectUpdate',
	'runDirectDelete',
	'runDirectMergeSync',
	'runDirectUpsert',
	'runArrayMerge(',
	'runSetMerge(',
	'runArrayDeleteFrom(',
	'runSetDeleteFrom(',
	'materializeMergeSource(',
	'materializeMergeSourceSync',
	'assertSingle',
	'SyncWriteOnlyQueryable',
	'writeOptionsSync',
	'constructLqEmitWriteSync',
	'assertLqWriteTarget',
	'readLqEmitSource',
]

// Missing-plugin diagnostics that must surface verbatim (absent-plugin
// controls prove the errors name the exact feature, never a sibling).
const MISSING_DIAGNOSTICS = ['mem-order', 'mem-insert']

// Async-stack markers that must never appear as CODE in any sync bundle
// (plain or minified). Doc comments name these classes when explaining why
// they are absent — `stripComments` runs before this check, so comment hits
// don't count. Sync bundles dispatch through installed handlers +
// SyncMemStore; the async adapter classes (MemStore/MemTable/MemQueryable/
// MemTransaction as value-space classes) must be absent. `runArrayMerge(`
// et al. are the async merge/deleteFrom runners (called with await in
// mem-merge.ts asyncMerge) — distinct from the sync runArrayMergeSync
// closure. The `MemTransaction` + async-merge markers trip only when a sync
// bundle pulls the async entry or the async-only runners.
const ASYNC_MARKERS = [
	'class MemQueryable',
	'class MemStore',
	'class MemTable',
	'class MemTransaction',
	'class BoundTable',
	'runTransaction',
	'joinPending',
	'class WriteOnlyQueryable',
	'pending promise',
	'constructLqEmitWrite(',
]

// CUD-bearing write outputs: presence is checked PER FILE below (emit
// helpers only exist in compiled-`lq` bundles; `runDirectInsert` only
// survives unminified output). This list stays empty — the bundle test
// asserts per-family presence; this script only asserts absence for
// read-only controls.
const CUD_PRESENT = []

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
	// Narrow bundles with no write plugins (base, ordering, and all
	// no-opt-in/missing controls): no CUD machinery. Write-enabled narrow
	// bundles (insert-only, combined) and the full-umbrella variants
	// (bundle-mem, bundle-cud) take the CUD-present branch instead —
	// absence there would mean the import was dropped.
	const narrowReadOnly =
		file === 'dist/bundle.js' ||
		file === 'dist/bundle.min.js' ||
		file.includes('bundle-order') ||
		file.includes('bundle-carry') ||
		file.includes('-oops') ||
		file.includes('missing')
	const stripped = stripSyncNames(raw.toString('utf8'))
	if (narrowReadOnly) {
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
			// a `sideEffects` drop of a bare feature import would remove
			// the class itself, not just its name occurrences.
			const hay = marker.startsWith('Sync') ? codeForCud : code
			if (!hay.includes(marker)) {
				console.error(`  CUD MARKER ABSENT (write bundle): ${marker}`)
				failed = true
			}
		}
	}
}

if (check && failed) process.exit(1)
if (!check && failed) process.exitCode = 1
