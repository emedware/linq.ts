/** Shared lq language-acceptance corpus (valid + invalid templates). */
export interface CorpusCase {
	body: string
	reason: string
}
export const VALID_CORPUS: CorpusCase[] = [
	{ body: 'from u in ${users} select u', reason: 'base read' },
	{ body: 'from u in ${users} where u.age > 25 select u.name', reason: 'where+select' },
	{ body: 'from u in ${users} orderby u.age select u', reason: 'accepted ordering' },
	{
		body: 'from u in ${users} orderby u.dept, u.age descending select u.name',
		reason: 'multi-key ordering',
	},
	{
		body: 'from c in ${customers} from o in c.orders select o.total',
		reason: 'member-from inner only',
	},
	{
		body: 'from c in ${customers} from o in c.orders select { c: c.name, t: o.total }',
		reason: 'member-from outer live',
	},
	{
		body: 'from c in ${items} from o in c.orders from t in o.items select t',
		reason: 'third-from chain',
	},
	{ body: 'from u in ${users} let a = u.age + 1 where a > 21 select a', reason: 'let inline' },
	{
		body: 'from u in ${users} join d in ${depts} on u.deptId equals d.id select { n: u.name }',
		reason: 'inner join',
	},
	{
		body: 'from u in ${users} join d in ${depts} on u.deptId equals d.id into g select { n: g.count() }',
		reason: 'groupJoin',
	},
	{
		body: 'from u in ${users} group u by u.deptId into g select { k: g.key, n: g.count() }',
		reason: 'group into',
	},
	{
		body: 'from u in ${users} group u by u.deptId into g where g.key > 1 select { k: g.key }',
		reason: 'key-only where after group',
	},
	{
		body: 'from u in ${users} group u by u.deptId into g where g.count() > 1 select { k: g.key }',
		reason: 'agg where after group',
	},
	{ body: 'from u in ${users} select u.age into a select a + 1', reason: 'scalar select-into' },
	{
		body: 'from u in ${users} where u.age > 20 select u.age into a where a > 25 select a',
		reason: 'where after select into',
	},
	{
		body: 'from u in ${users} select u into a join d in ${depts} on a.deptId equals d.id select d.name',
		reason: 'join after identity into',
	},
	{
		body: 'from u in ${users} select { id: u.deptId + 1 } into a join d in ${depts} on a.id equals d.id select { n: d.name }',
		reason: 'join after computed into',
	},
	{
		body: 'from u in ${users} select u.age into a join d in ${depts} on a equals d.id select d.name',
		reason: 'scalar join gap',
	},
	{
		body: 'from u in ${users} select { did: u.deptId } into a join d in ${depts} on a.did equals d.id into g from d in g.DefaultIfEmpty() select { n: a.did }',
		reason: 'left join after into gap',
	},
	{
		body: 'from u in ${users} join d in ${depts} on u.deptId equals d.id into g from d in g.DefaultIfEmpty() select { n: u.name }',
		reason: 'left join DefaultIfEmpty',
	},
	{
		body: 'from u in ${users} where u.age > ${min} select { n: ${k} }',
		reason: 'value placeholders',
	},
	{ body: 'from u in ${users} select u.{ name }', reason: 'receiver shorthand' },
]
export const INVALID_CORPUS: { body: string; match: RegExp; reason: string }[] = [
	{
		body: 'from u in ${users} from o in ${orders} select o',
		match: /only the first `from` takes/,
		reason: 'placeholder second from',
	},
	{
		body: 'from u in ${users} group u by u.deptId into g join d in ${depts} on g.key equals d.id select { n: d.name }',
		match: /join.*group.*into/,
		reason: 'DISCREPANCY-PIN join after group into',
	},
	{
		body: 'from u in ${users} group u by u.deptId into g orderby g.key select g',
		match: /orderby.*after.*into/,
		reason: 'DISCREPANCY-PIN orderby after group into',
	},
	{
		body: 'from u in ${users} join d in ${depts} on u.deptId equals d.id orderby u.age select u',
		match: /`orderby` between `join`/,
		reason: 'post-join orderby',
	},
	{
		body: 'from u in ${users} where x > 0 select u',
		match: /unknown range variable/,
		reason: 'unknown var',
	},
	{
		body: 'from u in ${users} select u.{ name, name: u.name }',
		match: /duplicate output field/,
		reason: 'dup keys',
	},
]
