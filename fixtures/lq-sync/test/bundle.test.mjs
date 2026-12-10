import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const BUNDLES = ['dist/bundle.js', 'dist/bundle.min.js']
const CUD_BUNDLES = ['dist/bundle-cud.js', 'dist/bundle-cud.min.js']
const OOPS_BUNDLES = ['dist/bundle-cud-oops.js', 'dist/bundle-cud-oops.min.js']
const ABSENT = ['unknown range variable', 'desugar', 'constructLqWrite', 'acorn', 'parseLqBody']

// Ratcheted ceilings (raw bytes) mirroring scripts/report-sizes.mjs — the
// fixture fails if the sync bundle grows past them.
const CEILINGS = {
	'dist/bundle.js': 44000,
	'dist/bundle.min.js': 17500,
	'dist/bundle-cud.js': 81000,
	'dist/bundle-cud.min.js': 32000,
	'dist/bundle-cud-oops.js': 47300,
	'dist/bundle-cud-oops.min.js': 18800,
}
const ABSENT_IMPORT = ["from '@linq.ts/lq", 'from "@linq.ts/lq', "from '@linq.ts/core", 'from "@linq.ts/core']

// CUD machinery markers: absent from the read-only default, present in the
// `+mem-cud` write variant (guards `sideEffects: false` + bare-import retention).
// `min: true` markers survive terser verbatim (checked in `.min.js` too);
// anything terser renames gets `min: false` (unminified-only check).
const CUD_MARKERS = [
	{ name: 'constructLqEmitWriteSync', min: true },
	{ name: 'assertLqWriteTarget', min: true },
	{ name: 'runDirectSync', min: false },
	{ name: 'planMerge', min: false },
]

test('bundles contain the expected numbers', () => {
	for (const file of [...BUNDLES, ...CUD_BUNDLES, ...OOPS_BUNDLES]) {
		const code = readFileSync(file, 'utf8')
		for (const n of ['1', '2', '3', '4', '5', '6', '7', '8']) assert.match(code, new RegExp(`\\b${n}\\b`), `${file} lacks ${n}`)
	}
})

test('bundles are parser-free', () => {
	for (const file of [...BUNDLES, ...CUD_BUNDLES, ...OOPS_BUNDLES]) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ABSENT) assert.doesNotMatch(code, new RegExp(marker), `${file} contains ${marker}`)
	}
})

test('bundles are self-contained (deps inlined, tree-shaken)', () => {
	for (const file of [...BUNDLES, ...CUD_BUNDLES, ...OOPS_BUNDLES]) {
		const code = readFileSync(file, 'utf8')
		// The `+mem-cud` opt-in arrives INLINED via the `resolveOnly` graph:
		// `from '@linq.ts/core/mem-cud'` (the subpath specifier) never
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

test('read-only bundle carries no CUD machinery; +mem-cud bundle does; no-opt-in verbs bundle carries none', () => {
	for (const file of [...BUNDLES, ...OOPS_BUNDLES]) {
		const code = readFileSync(file, 'utf8')
		for (const { name: marker, min } of CUD_MARKERS) {
			if (file.endsWith('.min.js') && !min) continue
			assert.doesNotMatch(code, new RegExp(marker), `${file} contains CUD ${marker}`)
		}
	}
	for (const file of CUD_BUNDLES) {
		const code = readFileSync(file, 'utf8')
		for (const { name: marker, min } of CUD_MARKERS) {
			if (file.endsWith('.min.js') && !min) continue
			assert.match(code, new RegExp(marker), `${file} lacks CUD ${marker}`)
		}
	}
})

test('read-only bundles exclude the unused table hierarchy and forwarding registration', () => {
	for (const file of ['dist/bundle.js', 'dist/bundle-cud-oops.js']) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ['ATableBase', 'AQueryTable', 'installForwardingStubs'])
			assert.ok(!code.includes(marker), `${file} retains unused ${marker}`)
	}
})

test('bundles stay under the ratcheted size ceilings', () => {
	for (const file of [...BUNDLES, ...CUD_BUNDLES, ...OOPS_BUNDLES]) {
		const code = readFileSync(file, 'utf8')
		assert.ok(
			Buffer.byteLength(code) <= CEILINGS[file],
			`${file} is ${Buffer.byteLength(code)} bytes, over ceiling ${CEILINGS[file]}`
		)
	}
})

test('read bundle displays 1..8; +mem-cud bundle executes the insert and displays 2,4,6,8', () => {
	for (const file of BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '1,2,3,4,5,6,7,8', `${file} printed ${out}`)
	}
	for (const file of CUD_BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '2,4,6,8', `${file} printed ${out}`)
	}
})

test('no-opt-in verbs bundle throws the mem-cud opt-in error', () => {
	for (const file of OOPS_BUNDLES) {
		assert.throws(
			() => execFileSync(process.execPath, [file], { encoding: 'utf8' }),
			/Sync CUD is not installed/,
			`${file} should throw the mem-cud opt-in error`
		)
	}
})

