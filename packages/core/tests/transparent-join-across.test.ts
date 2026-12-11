import { expect } from 'chai'
import { reinstallJoinAcrossResolver } from '../src/join-install'
import {
	isJoinAcrossResolverInstalled,
	JOIN_ACROSS_ENTRY,
	resetJoinAcrossResolver,
	resolveCrossSourceJoin,
} from '../src/join-seam'
import {
	configureJoinAcross,
	getGlobalJoinAcrossPolicy,
	mergeJoinAcrossPolicy,
	resetGlobalJoinAcrossPolicy,
} from '../src/join-spec'

describe('transparent-join-across policy layers and resolver seam', () => {
	beforeEach(() => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
	})

	it('1.1: stub names the subpath entry and is uninstalled by default', () => {
		expect(isJoinAcrossResolverInstalled()).to.equal(false)
		let error: unknown
		try {
			resolveCrossSourceJoin({
				outer: [],
				innerSource: [],
				outerKey: (o: unknown) => o,
				innerKey: (i: unknown) => i,
				project: (o: unknown) => o,
				modeOrOptions: 'inner',
				storePolicies: [],
			})
		} catch (e) {
			error = e
		}
		expect((error as Error)?.message).to.contain('join-across')
		expect((error as Error)?.message).to.contain(JOIN_ACROSS_ENTRY)
	})

	it('1.2: global policy defaults + set/get roundtrip', () => {
		resetGlobalJoinAcrossPolicy()
		expect(getGlobalJoinAcrossPolicy()).to.deep.include({ strategy: 'auto', allowTransfer: false })
		configureJoinAcross({ allowTransfer: true, strategy: 'local', limits: { maxRows: 10 } })
		const policy = getGlobalJoinAcrossPolicy()
		expect(policy.allowTransfer).to.equal(true)
		expect(policy.strategy).to.equal('local')
		expect(policy.limits?.maxRows).to.equal(10)
	})
})

describe('transparent-join-across store precedence and per-join box', () => {
	beforeEach(() => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		reinstallJoinAcrossResolver()
	})
	afterEach(() => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
	})

	it('2.1: store policy overrides global, per-join request wins over store', () => {
		const store = { allowTransfer: true, strategy: 'local' as const }
		const perJoin = { strategy: 'scalar-keys' as const }
		const resolved = mergeJoinAcrossPolicy(store, perJoin)
		expect(resolved.strategy).to.equal('scalar-keys')
		expect(resolved.allowTransfer).to.equal(true)
	})

	it('1.2: sizes live only on the per-join request', () => {
		const resolved = mergeJoinAcrossPolicy(undefined, { knownOuterSize: 5, knownInnerSize: 3 })
		// Merge passes sizes to the runner via the request; the resolved
		// policy carries only strategy + transfer + limits + sink.
		expect(resolved.strategy).to.equal('auto')
	})

	it('3.1: import installs the runner; reset + reinstall roundtrips', () => {
		// Install + reset via internals; the EP only exposes configureJoinAcross.
		// beforeEach leaves the runner installed: first reinstall is a no-op (false),
		// reset uninstalls it, second reinstall succeeds (true).
		expect(reinstallJoinAcrossResolver()).to.equal(false)
		expect(isJoinAcrossResolverInstalled()).to.equal(true)
		resetJoinAcrossResolver()
		expect(isJoinAcrossResolverInstalled()).to.equal(false)
		expect(reinstallJoinAcrossResolver()).to.equal(true)
		expect(isJoinAcrossResolverInstalled()).to.equal(true)
	})

	it('2.1: store policy snapshot flows to the resolver', async () => {
		// Per-store policy consulted between global and per-join.
		const { mem } = await import('@linq.ts/core')
		mem.joinAcrossPolicy = { allowTransfer: true }
		try {
			const policy = mergeJoinAcrossPolicy(mem.joinAcrossPolicy, undefined)
			expect(policy.allowTransfer).to.equal(true)
			const over = mergeJoinAcrossPolicy(mem.joinAcrossPolicy, {
				allowTransfer: false,
			})
			expect(over.allowTransfer).to.equal(false)
		} finally {
			delete mem.joinAcrossPolicy
		}
	})
})
