import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const BUNDLES = ['dist/bundle.js', 'dist/bundle.min.js']
const ABSENT = ['unknown range variable', 'desugar', 'constructLqWrite', 'acorn', 'parseLqBody']
const ABSENT_IMPORT = ["from '@linq.ts/lq", 'from "@linq.ts/lq', "from '@linq.ts/core", 'from "@linq.ts/core']

test('bundles contain the expected numbers', () => {
	for (const file of BUNDLES) {
		const code = readFileSync(file, 'utf8')
		for (const n of ['2', '4', '6', '8']) assert.match(code, new RegExp(`\\b${n}\\b`), `${file} lacks ${n}`)
	}
})

test('bundles are parser-free', () => {
	for (const file of BUNDLES) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ABSENT) assert.doesNotMatch(code, new RegExp(marker), `${file} contains ${marker}`)
	}
})

test('bundles are self-contained (deps inlined, tree-shaken)', () => {
	for (const file of BUNDLES) {
		const code = readFileSync(file, 'utf8')
		for (const marker of ABSENT_IMPORT)
			assert.doesNotMatch(code, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${file} keeps external ${marker}`)
	}
})

test('bundle executes the insert and displays 2,4,6,8', () => {
	for (const file of BUNDLES) {
		const out = execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim().split('\n').pop()
		assert.equal(out, '2,4,6,8', `${file} printed ${out}`)
	}
})
