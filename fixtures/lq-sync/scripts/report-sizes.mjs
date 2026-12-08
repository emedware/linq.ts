import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

// Size ceilings (raw + gzip bytes) for the slim sync bundle. Bump only with
// a recorded reason — the point of the fixture is to keep sync sugar cheap.
// Baseline after the slim-sync-bundle diet: bundle.js 74214 raw / 18097 gzip,
// bundle.min.js 33012 raw / 8403 gzip (~10% headroom below). Down from
// 100204 / 23546 at the change's start.
const CEILINGS = {
	'dist/bundle.js': { raw: 82000, gzip: 20000 },
	'dist/bundle.min.js': { raw: 37000, gzip: 9300 },
}

// Async-stack markers that must never appear in the sync bundle (plain or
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
}

if (check && failed) process.exit(1)
if (!check && failed) process.exitCode = 1
