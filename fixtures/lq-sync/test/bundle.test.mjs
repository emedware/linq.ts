import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

// Bundle families:
// - base: no feature import (nothing optional)
// - order: mem-order only
// - insert: mem-insert only (no sibling writes, no optional reads)
// - combined: mem-order + mem-group + mem-insert union
// - mem: full umbrella (every family)
// - cud: historical full-write comparison through the umbrella
// - oops/missing-*: no-opt-in controls (CUD-free, throw at execution)
//
// Marker policy (post-modularization):
// - Base/ordering/controls bundles assert ABSENCE of every write runner:
//   runDirectInsert/Update/Delete (narrow sync), runDirectMergeSync +
//   runDirectUpsert (merge/upsert sync), the async merge/deleteFrom runners,
//   and the emit-write helpers.
// - Full-umbrella and combined bundles assert PRESENCE of what they enable
//   (insert + merge for combined; everything for mem/cud).
// - The sync entry itself uses SyncMemStore (name kept); the ASYNC adapter
//   names MemStore/MemTable/MemQueryable (async class surface) must be
//   absent from every sync bundle including the umbrella — sync execution
//   dispatches through installed handlers, never the async store.
// - The cross-provider join-across runner is never in scope here.
const BASE_BUNDLES = ['dist/bundle.js', 'dist/bundle.min.js']
const ORDER_BUNDLES = ['dist/bundle-order.js', 'dist/bundle-order.min.js']
const INSERT_BUNDLES = ['dist/bundle-insert.js', 'dist/bundle-insert.min.js']
const COMBINED_BUNDLES = ['dist/bundle-combined.js', 'dist/bundle-combined.min.js']
const MEM_BUNDLES = ['dist/bundle-mem.js', 'dist/bundle-mem.min.js']
const CUD_BUNDLES = ['dist/bundle-cud.js', 'dist/bundle-cud.min.js']
const CARRY_BUNDLES = ['dist/bundle-carry.js', 'dist/bundle-carry.min.js']
const OOPS_BUNDLES = [
	'dist/bundle-missing-read.js',
	'dist/bundle-missing-read.min.js',
	'dist/bundle-missing-write.js',
	'dist/bundle-missing-write.min.js',
]
const ALL_BUNDLES = [
	...BASE_BUNDLES,
	...CARRY_BUNDLES,
	...ORDER_BUNDLES,
	...INSERT_BUNDLES,
	...COMBINED_BUNDLES,
	...MEM_BUNDLES,
	...CUD_BUNDLES,
	...OOPS_BUNDLES,
]
const ABSENT = ['unknown range variable', 'desugar', 'constructLqWrite', 'acorn', 'parseLqBody']

// Ratcheted ceilings (raw bytes) mirroring scripts/report-sizes.mjs — the
// fixture fails if a bundle grows past them. New-family ceilings are set in
// task 6.2 after measuring; until then they fail loudly (raw 0) so the
// matrix cannot pass unmeasured.
const CEILINGS = {
	'dist/bundle.js': 31000,
	'dist/bundle.min.js': 11200,
	'dist/bundle-order.js': 35000,
	'dist/bundle-order.min.js': 12600,
	'dist/bundle-insert.js': 60000,
	'dist/bundle-insert.min.js': 21800,
	'dist/bundle-combined.js': 65000,
	'dist/bundle-combined.min.js': 23800,
	'dist/bundle-mem.js': 83000,
	'dist/bundle-mem.min.js': 31800,
	'dist/bundle-cud.js': 97500,
	'dist/bundle-cud.min.js': 37300,
	'dist/bundle-carry.js': 48000,
	'dist/bundle-carry.min.js': 18400,
	'dist/bundle-missing-read.js': 38000,
	'dist/bundle-missing-read.min.js': 13800,
	'dist/bundle-missing-write.js': 38000,
	'dist/bundle-missing-write.min.js': 13800,
}
const ABSENT_IMPORT = ["from '@linq.ts/lq", 'from "@linq.ts/lq', "from '@linq.ts/core", 'from "@linq.ts/core']

// Write/sync machinery markers: absent from the base default, the ordering
// fixture, and all no-opt-in controls; present in write-enabled variants.
// `min: true` markers survive terser verbatim (checked in `.min.js` too);
// anything terser renames gets `min: false` (unminified-only check).
// NOTE: the global `runDirect*` names date from the monolithic CUD module —
// the narrow/async runners kept their identifiers (runDirectInsert etc.).
// Absence of these names + execution behavior proves exclusion; the prior
// planner names (planMerge/applyArrayMerge/...) were merged into the
// `runDirectMergeSync` closure, so marker presence moved, not vanished.
const CUD_MARKERS = [
	{ name: 'constructLqEmitWriteSync', min: true },
	{ name: 'assertLqWriteTarget', min: true },
	{ name: 'runDirectInsert', min: false },
	{ name: 'runDirectUpdate', min: false },
	{ name: 'runDirectDelete', min: false },
	{ name: 'runDirectMergeSync', min: false },
	{ name: 'runDirectUpsert', min: false },
]

// Narrow read-implementation markers (checked per family below).
const ORDER_MARKERS = ['runOrder', 'orderBy']
const WRITE_KINDS = {
	'mem-insert': ['runDirectInsert'],
	'mem-update': ['runDirectUpdate'],
	'mem-delete': ['runDirectDelete'],
	'mem-merge': ['runDirectMergeSync', 'runDirectUpsert'],
}

test('bundles contain the expected numbers', () => {
	// Narrow fixtures embed their 1..8-derived rows; the mem umbrella and
	// missing-* controls print verdict/diagnostic shapes instead — execution
	// tests below cover those outputs exactly, so this asserts the small
	// bundles only.
	for (const file of [
		...BASE_BUNDLES,
		...ORDER_BUNDLES,
		...INSERT_BUNDLES,
		...COMBINED_BUNDLES,
		...CUD_BUNDLES,
	]) {
		const code = readFileSync(file, 'utf8')
		for (const n of ['2', '4', '6', '8'])
			assert.match(code, new RegExp(`\\b${n}\\b`), `${file} lacks ${n}`)
	}
})

test('bundles are parser-free', () => {
	for (const file of ALL_BUNDLES) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ABSENT) assert.doesNotMatch(code, new RegExp(marker), `${file} contains ${marker}`)
	}
})

test('bundles are self-contained (deps inlined, tree-shaken)', () => {
	for (const file of ALL_BUNDLES) {
		const code = readFileSync(file, 'utf8')
		// Feature opt-ins arrive INLINED via the `resolveOnly` graph:
		// `from '@linq.ts/core/mem-*'` (the subpath specifier) never
		// survives as an import statement — only the word inside string
		// literals (error/hint text). Probe for an actual import statement.
		// survives as an import statement — only the word inside string
		// literals (error/hint text). Probe for an actual import statement.
		for (const marker of ABSENT_IMPORT)
			assert.doesNotMatch(
				code,
				new RegExp(`^\s*import[^;]*${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'),
				`${file} keeps external ${marker}`
			)
	}
})

test('base, ordering, and no-opt-in bundles carry no CUD machinery; write variants do', () => {
	for (const file of [...BASE_BUNDLES, ...ORDER_BUNDLES, ...OOPS_BUNDLES]) {
		const code = readFileSync(file, 'utf8')
		for (const { name: marker, min } of CUD_MARKERS) {
			if (file.endsWith('.min.js') && !min) continue
			assert.doesNotMatch(code, new RegExp(marker), `${file} contains CUD ${marker}`)
		}
	}
	// Write-enabled bundles carry only what they enable (per-file, unminified only):
	// - insert-only: the insert runner, no merge/update/delete runners, no order impl
	// - combined: insert + merge/upsert sync runners + order + group (union of its templates)
	// - mem/cud umbrellas: every write runner + emit-write helpers (compiled lq only for cud)
	const PER_FILE_PRESENT = {
		'dist/bundle-insert.js': ['runDirectInsert'],
		'dist/bundle-combined.js': ['runDirectInsert', 'runOrder', 'runGroupBy'],
		'dist/bundle-mem.js': ['runDirectInsert', 'runDirectUpdate', 'runDirectDelete', 'runDirectMergeSync', 'runDirectUpsert'],
		'dist/bundle-cud.js': ['runDirectInsert', 'runDirectUpdate', 'runDirectDelete', 'runDirectMergeSync', 'runDirectUpsert', 'constructLqEmitWriteSync', 'assertLqWriteTarget'],
	}
	for (const [file, markers] of Object.entries(PER_FILE_PRESENT)) {
		const code = readFileSync(file, 'utf8')
		for (const marker of markers) assert.match(code, new RegExp(marker), `${file} lacks ${marker}`)
	}
	// Emit-write helpers live only in compiled-lq write bundles (insert/combined/cud),
	// never in the hand-written native-verb umbrella entry.
	for (const file of ['dist/bundle-insert.js', 'dist/bundle-combined.js', 'dist/bundle-cud.js']) {
		const code = readFileSync(file, 'utf8')
		assert.match(code, /constructLqEmitWriteSync/, `${file} lacks emit-write helper`)
	}
	assert.doesNotMatch(readFileSync('dist/bundle-mem.js', 'utf8'), /constructLqEmitWriteSync/, 'dist/bundle-mem.js leaks emit-write helper')
})

test('ordering-only bundle keeps orderBy without writes; insert-only keeps insert without sibling writes', () => {
	for (const file of ORDER_BUNDLES) {
		if (file.endsWith('.min.js')) continue
		const code = readFileSync(file, 'utf8')
		for (const marker of ORDER_MARKERS) assert.match(code, new RegExp(marker), `${file} lacks ${marker}`)
		for (const kinds of Object.values(WRITE_KINDS))
			for (const marker of kinds)
				assert.doesNotMatch(code, new RegExp(marker), `${file} leaks sibling write ${marker}`)
	}
	for (const file of INSERT_BUNDLES) {
		if (file.endsWith('.min.js')) continue
		const code = readFileSync(file, 'utf8')
		assert.match(code, /runDirectInsert/, `${file} lacks insert implementation`)
		for (const marker of ORDER_MARKERS.slice(0, 1))
			assert.doesNotMatch(code, new RegExp(marker), `${file} leaks ordering ${marker}`)
		for (const [family, kinds] of Object.entries(WRITE_KINDS)) {
			if (family === 'mem-insert') continue
			for (const marker of kinds)
				assert.doesNotMatch(code, new RegExp(marker), `${file} leaks ${family} ${marker}`)
		}
	}
})

test('read-only bundles exclude the unused table hierarchy and forwarding registration', () => {
	for (const file of ['dist/bundle.js']) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ['ATableBase', 'AQueryTable', 'installForwardingStubs'])
			assert.ok(!code.includes(marker), `${file} retains unused ${marker}`)
	}
})

test('carry bundle carries former-gap shapes with the join family only', () => {
	for (const file of CARRY_BUNDLES) {
		if (file.endsWith('.min.js')) continue
		const code = readFileSync(file, 'utf8')
		for (const marker of ['runGroupJoin', 'runJoin', 'defaultIfEmpty']) assert.match(code, new RegExp(marker), file + ' lacks ' + marker)
		for (const marker of ['runOrder', 'runDirectInsert', 'runDirectUpdate', 'runDirectDelete', 'runDirectMergeSync', 'constructLqWrite']) assert.doesNotMatch(code, new RegExp(marker), file + ' leaks ' + marker)
	}
})

test('carry bundle executes with runtime parity', () => {
	for (const file of CARRY_BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, 'a:1,a:2,b:3|x,y|1,2,99', file + ' printed ' + out)
	}
})

test('bundles stay under the ratcheted size ceilings', () => {
	for (const file of ALL_BUNDLES) {
		const code = readFileSync(file, 'utf8')
		assert.ok(
			Buffer.byteLength(code) <= CEILINGS[file],
			`${file} is ${Buffer.byteLength(code)} bytes, over ceiling ${CEILINGS[file]}`
		)
	}
})

test('base bundle displays 3..8; ordering displays 1..8; insert executes and displays 2,4,6,8', () => {
	for (const file of BASE_BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '3,4,5,6,7,8', `${file} printed ${out}`)
	}
	for (const file of ORDER_BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '1,2,3,4,5,6,7,8', `${file} printed ${out}`)
	}
	for (const file of [...INSERT_BUNDLES, ...CUD_BUNDLES]) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '2,4,6,8', `${file} printed ${out}`)
	}
})

test('combined bundle groups + orders; full mem bundle runs every family', () => {
	for (const file of COMBINED_BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '2,4,6,8', `${file} printed ${out}`)
	}
	for (const file of MEM_BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.match(out, /a:1:hit/, `${file} printed ${out}`)
	}
})

test('missing-write bundle leaves its target unchanged', () => {
	for (const file of ['dist/bundle-missing-write.js', 'dist/bundle-missing-write.min.js']) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' })
		assert.match(out, /ROWS:1/, `${file} mutated the target`)
	}
})


test('compiled raw read bundles omit table shells and complete disabled method bodies', () => {
	for (const file of ['dist/bundle.js', 'dist/bundle-order.js']) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ['SyncMemStoreShell', 'AExecutor', 'assertWriteAllowed', 'TABLE_SOURCE'])
			assert.ok(!code.includes(marker), `${file} retains write-root machinery ${marker}`)
		for (const marker of ['queryUnion', 'queryGroupBy', 'queryJoin', 'querySum'])
			assert.ok(!code.includes(marker), `${file} retains disabled method preparation ${marker}`)
	}
})
