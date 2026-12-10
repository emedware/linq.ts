/**
 * Full-memory control: every in-memory family via the side-effect-only
 * `@linq.ts/core/mem` umbrella (explicit hand-written import — the compiler
 * never auto-imports it). Ordering + set + grouping + join + insert + update
 * + delete + merge + sequence verdicts run here; the bundle must enable all
 * of them while excluding async memory classes and the cross-provider
 * `join-across` runner.
 */
import '@linq.ts/core/mem'
import { from } from '@linq.ts/core/sync'

const rows = [
	{ id: 1, dept: 'a', v: 10 },
	{ id: 2, dept: 'b', v: 20 },
	{ id: 3, dept: 'a', v: 30 },
]
const t = from(rows)
t.update({ id: 1 }, { v: 11 })
t.insert([{ id: 4, dept: 'b', v: 40 }])
t.mergeFrom(from([{ id: 2, patch: 21 }]), (tgt, src) => tgt.id === src.id, {
	whenMatched: (_t, s) => ({ v: s.patch }),
	whenNotMatched: (s) => ({ id: s.id, dept: 'x', v: s.patch }),
})
t.deleteFrom(from([{ id: 3 }]), (tgt, src) => tgt.id === src.id)

const out = t
	.where((r) => r.v > 10)
	.orderBy((r) => r.id)
	.distinct()
	.groupBy(
		(r) => r.dept,
		(key, es) => ({ d: key, n: es.count() })
	)
	.join(
		[{ d: 'a' }],
		(g) => g.d,
		(d) => d.d,
		(g, d) => `${g.d}:${g.n}:${d ? 'hit' : 'miss'}`
	)
	.concat(from([{ d: 'z', n: 0 }]).select((r) => `${r.d}:${r.n}:extra`))
	.toArray()

// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(JSON.stringify(out))
