/**
 * Former-gap fixture: member-`from` with a live outer variable, a scalar
 * `select … into` join, and a left join after an object continuation — all
 * compiled sync through the packed tarballs. The sync compiler injects only
 * the join family (`mem-join` + `mem-sequence` for the left join); the
 * pair-carry `selectMany` is base API. Output rows prove runtime parity.
 */
import { from } from '@linq.ts/core/sync'

const customers = from([
	{ name: 'a', orders: [{ total: 1 }, { total: 2 }] },
	{ name: 'b', orders: [{ total: 3 }] },
])
const users = from([{ deptId: 1 }, { deptId: 2 }, { deptId: 99 }])
const depts = from([
	{ id: 1, name: 'x' },
	{ id: 2, name: 'y' },
])

// Pair-carry: outer `c` stays live past the member-from.
const carried =
	lq`from c in ${customers} from o in c.orders select { c: c.name, t: o.total }`.toArray() as {
		c: string
		t: number
	}[]

// Scalar continuation join: `on a equals d.id` addresses the scalar rows.
const joined =
	lq`from u in ${users} select u.deptId into a join d in ${depts} on a equals d.id select d.name`.toArray() as string[]

// Left join after an object continuation: matches + unmatched + default.
const left =
	lq`from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from d in g.DefaultIfEmpty() select { n: a.did }`.toArray() as {
		n: number
	}[]

// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(
	[
		carried.map((r) => `${r.c}:${r.t}`).join(','),
		joined.join(','),
		left.map((r) => r.n).join(','),
	].join('|')
)
