import { expect } from 'chai'
import {
	analyzeSingleFrom,
	analyzeWriteTemplate,
	checkSingleFromTemplate,
	checkWriteTemplate,
	type ElementProps,
} from '../src/typecheck'

const BT = String.fromCharCode(96)
const users = new Map<string, string>([
	['name', 'string'],
	['age', 'number'],
])
const resolveUsers = (i: number): ElementProps | null => (i === 0 ? users : null)
const legacy = new Map<string, string>([
	['name', 'string'],
	['active', 'boolean'],
	['id', 'number'],
])
const resolveBoth = (i: number): ElementProps | null => (i === 0 ? users : i === 1 ? legacy : null)

describe('lq-editor typecheck (single-from)', () => {
	it('resolves in-${src} element type and binds the range var', () => {
		const plan = analyzeSingleFrom('from u in ${users} where u.age > 0 select u')
		expect(plan?.rangeVar).to.equal('u')
		expect(plan?.sourceIndex).to.equal(0)
		expect(plan?.fragments.map((f) => f.kind)).to.deep.equal(['where', 'select'])
	})
	it('reports unknown members with the runtime error-string shape', () => {
		const diags = checkSingleFromTemplate(
			"from u in ${users} where u.nam != 'x' select u",
			resolveUsers
		)
		expect(diags).to.have.length(1)
		expect(diags[0].message).to.match(
			/lq: clause 2 \(where\) unknown range variable 'u\.nam' \(visible: u\)/
		)
	})
	it('flags comparison mismatches naming both types, skips placeholders', () => {
		const bad = checkSingleFromTemplate(
			"from u in ${users} where u.age != 'Finance' select u",
			resolveUsers
		)
		expect(bad).to.have.length(1)
		expect(bad[0].message).to.match(/type mismatch: number vs string/)
		const opaque = checkSingleFromTemplate(
			'from u in ${users} where u.age != ${threshold} select u',
			resolveUsers
		)
		expect(opaque).to.deep.equal([])
	})
	it('passes clean templates and skips out-of-scope shapes', () => {
		expect(
			checkSingleFromTemplate('from u in ${users} where u.age > 0 select u.name', resolveUsers)
		).to.deep.equal([])
		// join/group/multi-from are out of scope: no diagnostics, never crashes
		expect(
			checkSingleFromTemplate(
				'from u in ${a} join d in ${b} on u.id equals d.id select u',
				resolveUsers
			)
		).to.deep.equal([])
		expect(
			checkSingleFromTemplate('from g in ${rows} group u by u.dept into g select g', resolveUsers)
		).to.deep.equal([])
		expect(
			checkSingleFromTemplate('from a in ${x} from b in a.items select b', resolveUsers)
		).to.deep.equal([])
		// unresolved placeholder: skip
		expect(
			checkSingleFromTemplate("from u in ${users} where u.nam != 'x' select u", () => null)
		).to.deep.equal([])
		void BT
	})
	it('binds write target and insertion-source variables with shared diagnostics', () => {
		const users = new Map<string, string>([
			['name', 'string'],
			['age', 'number'],
			['id', 'number'],
		])
		// update: unknown member on the bound target reports the shared shape
		const bad = checkWriteTemplate(
			'update u in ${t} where u.nam != 1 select { age: 1 }',
			resolveBoth
		)
		expect(bad).to.have.length(1)
		expect(bad?.[0].message).to.match(/lq: clause 2 \(where\) unknown range variable 'u\.nam'/)
		// comparison mismatch names both types, placeholders stay opaque
		const mismatch = checkWriteTemplate(
			"update u in ${t} where u.age != 'Finance' select { age: 1 }",
			resolveBoth
		)
		expect(mismatch).to.have.length(1)
		expect(mismatch?.[0].message).to.match(/type mismatch: number vs string/)
		expect(
			checkWriteTemplate('update u in ${t} where u.age != ${x} select { age: 1 }', resolveBoth)
		).to.deep.equal([])
		// source-driven insert binds the insertion-source variable
		const srcBad = checkWriteTemplate(
			'insert in ${t} from s in ${src} where s.nam select { id: s.id }',
			resolveBoth
		)
		expect(srcBad).to.have.length(1)
		expect(srcBad?.[0].message).to.match(/unknown range variable 's\.nam'/)
		expect(
			checkWriteTemplate(
				'insert in ${t} from s in ${src} where s.active select { id: s.id }',
				resolveBoth
			)
		).to.deep.equal([])
		// target-only insert carries no variable: no diagnostics here
		expect(checkWriteTemplate('insert in ${t} select { id: 1 }', () => users)).to.deep.equal([])
		// dynamic source: unresolvable placeholder degrades to syntax-only (null)
		expect(
			checkWriteTemplate('update u in ${t} where u.nam != 1 select { age: 1 }', () => null)
		).to.equal(null)
		// non-write templates are not write scope (null)
		expect(checkWriteTemplate('from u in ${users} select u', resolveBoth)).to.equal(null)
		// delete without select still binds the target for where fragments
		const delBad = checkWriteTemplate('delete u in ${t} where u.nam != 1', resolveBoth)
		expect(delBad).to.have.length(1)
		expect(delBad?.[0].message).to.match(/unknown range variable 'u\.nam'/)
	})
	it('selected patch fields diagnose against the known target type', () => {
		const users = new Map<string, string>([
			['name', 'string'],
			['age', 'number'],
		])
		const resolveUsers = (i: number): ElementProps | null => (i === 0 ? users : null)
		// unknown output key on a KNOWN type diagnoses…
		const bad = checkWriteTemplate('update u in ${t} select { nam: 1 }', resolveUsers)
		expect(bad).to.have.length(1)
		expect(bad?.[0].message).to.match(/unknown selected property 'nam'/)
		expect(bad?.[0].message).to.match(/clause 2 \(select\)/)
		// …while known keys stay silent, and dynamic sources stay silent
		expect(checkWriteTemplate('update u in ${t} select { age: 1 }', resolveUsers)).to.deep.equal([])
		expect(checkWriteTemplate('update u in ${t} select { nam: 1 }', () => null)).to.equal(null)
	})
	it('write scope binds target and insertion-source placeholders', () => {
		const update = analyzeWriteTemplate('update u in ${t} where u.id === 1 select { age: 1 }')
		expect(update?.op).to.equal('update')
		expect(update?.vars).to.deep.equal([{ name: 'u', placeholderIndex: 0, role: 'target' }])
		const src = analyzeWriteTemplate('insert in ${t} from s in ${src} select { id: s.id }')
		expect(src?.op).to.equal('insert')
		expect(src?.vars).to.deep.equal([{ name: 's', placeholderIndex: 1, role: 'source' }])
		expect(analyzeWriteTemplate('insert in ${t} select { id: 1 }')?.vars).to.deep.equal([])
		expect(analyzeWriteTemplate('from u in ${users} select u')).to.equal(null)
	})
	it('write scope binds source-driven update/delete pairs with join keys', () => {
		const sd = analyzeWriteTemplate(
			'update u in ${t} from s in ${src} on u.id equals s.id where s.active select { name: s.name }'
		)
		expect(sd?.op).to.equal('update')
		expect(sd?.vars.slice(0, 2)).to.deep.equal([
			{ name: 'u', placeholderIndex: 0, role: 'target' },
			{ name: 's', placeholderIndex: 1, role: 'source' },
		])
		const del = analyzeWriteTemplate(
			'delete u in ${t} from s in ${gone} on u.id equals s.id where s.retired'
		)
		expect(del?.op).to.equal('delete')
		expect(del?.vars.slice(0, 2)).to.deep.equal([
			{ name: 'u', placeholderIndex: 0, role: 'target' },
			{ name: 's', placeholderIndex: 1, role: 'source' },
		])
		const target = new Map<string, string>([
			['id', 'number'],
			['name', 'string'],
		])
		const source = new Map<string, string>([
			['id', 'number'],
			['name', 'string'],
			['active', 'boolean'],
		])
		const resolvePair = (i: number): ElementProps | null =>
			i === 0 ? target : i === 1 ? source : null
		// Pair-aware: both range vars visible in where and the patch.
		expect(
			checkWriteTemplate(
				'update u in ${t} from s in ${src} on u.id equals s.id where s.active select { name: s.name }',
				resolvePair
			)
		).to.deep.equal([])
		// Key scope names the variable plus the visible pair (clause 1).
		const keyBad = checkWriteTemplate(
			'update u in ${t} from s in ${src} on x.id equals s.id select { name: s.name }',
			resolvePair
		)
		expect(keyBad?.map((d) => d.message).join('\n')).to.match(/clause 1 \(on\)/)
		expect(keyBad?.map((d) => d.message).join('\n')).to.match(/unknown range variable 'x'/)
		expect(keyBad?.map((d) => d.message).join('\n')).to.match(/u, s/)
		// Unknown members on either side report pair-aware.
		const memBad = checkWriteTemplate(
			'update u in ${t} from s in ${src} on u.id equals s.id where s.nam select { name: s.name }',
			resolvePair
		)
		expect(memBad).to.have.length(1)
		expect(memBad?.[0].message).to.match(/unknown range variable 's\.nam'/)
	})
	it('expands receiver shorthand so unknown members report like the object form', () => {
		const diags = checkSingleFromTemplate('from u in ${users} select u.{ nam }', resolveUsers)
		expect(diags).to.have.length(1)
		expect(diags[0].message).to.match(
			/lq: clause 2 \(select\) unknown range variable 'u\.nam' \(visible: u\)/
		)
		expect(
			checkSingleFromTemplate('from u in ${users} select u.{ name, age: u.age + 1 }', resolveUsers)
		).to.deep.equal([])
		// A receiver that is not the range var is not expanded here: the
		// syntax validator (validateSource) owns that diagnostic.
		expect(
			checkSingleFromTemplate('from u in ${users} select x.{ id }', resolveUsers)
		).to.deep.equal([])
	})
})

describe('lq-editor ranged diagnostics (2.1/2.2)', () => {
	it('returns real original spans for unknown members and comparison mismatches', async () => {
		const { checkSingleFromTemplate } = await import('../src/typecheck')
		const body = 'from u in ${users} where u.nam != 1 select u'
		const diags = checkSingleFromTemplate(body, resolveUsers)
		expect(diags).to.have.length(1)
		expect(diags[0].clauseIndex).to.equal(2)
		expect(body.slice(diags[0].start, diags[0].end)).to.equal('u.nam')
		const cmp = checkSingleFromTemplate(
			"from u in ${users} where u.age != 'Finance' select u",
			resolveUsers
		)
		expect(cmp).to.have.length(1)
		expect(cmp[0].message).to.match(/type mismatch: number vs string/)
		const slice = "from u in ${users} where u.age != 'Finance' select u".slice(
			cmp[0].start,
			cmp[0].end
		)
		expect(slice).to.contain("u.age != 'Finance'")
	})
	it('exposes shared editor analysis with interpolation exclusions and lazy types', async () => {
		const { analyzeTemplate, interpolationSpans } = await import('../src/typecheck')
		const body = 'from u in ${users} where u.age > ${min} select u.name'
		const a = analyzeTemplate(body, resolveUsers)
		expect(a?.kind).to.equal('read')
		expect(a?.visibleVars).to.deep.equal(['u'])
		expect(a?.clauses.map((c) => c.kind)).to.deep.equal(['from', 'where', 'select'])
		expect(a?.interpolations).to.have.length(2)
		// Interpolation exclusion: the `${users}` source span is excluded.
		const srcSpan = interpolationSpans(body)[0]
		expect(body.slice(srcSpan.start, srcSpan.end)).to.equal('${users}')
		expect(a?.resolveVar('u')?.props.get('age')).to.equal('number')
		expect(a?.resolveVar('x')).to.equal(null)
		// Unknown source fallback.
		expect(analyzeTemplate(body, () => null)).to.equal(null)
		// Write target + source-driven insert bindings.
		const w = analyzeTemplate('update u in ${t} where u.nam != 1 select { age: 1 }', resolveBoth)
		expect(w?.kind).to.equal('update')
		expect(w?.visibleVars).to.deep.equal(['u'])
		const sd = analyzeTemplate(
			'insert in ${t} from s in ${src} where s.nam select { id: s.id }',
			resolveBoth
		)
		expect(sd?.visibleVars).to.deep.equal(['s'])
	})
})
