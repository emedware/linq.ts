/** Registers complete sequence methods and their deferred iterable kernels. */
import { installMemFeature } from './mem-features'
import {
	runAppend,
	runConcatAfter,
	runDefaultIfEmpty,
	runPrepend,
	runReverse,
	runSkipLast,
	runSkipWhile,
	runTakeLast,
	runTakeWhile,
} from './mem-sequence-impl'
import {
	queryAppend,
	queryChunk,
	queryConcat,
	queryDefaultIfEmpty,
	queryPrepend,
	queryReverse,
	querySkipLast,
	querySkipWhile,
	queryTakeLast,
	queryTakeWhile,
	queryZip,
} from './mem-sequence-methods'

installMemFeature('mem-sequence', {
	'method:concat': queryConcat as (...args: never[]) => unknown,
	'method:append': queryAppend as (...args: never[]) => unknown,
	'method:prepend': queryPrepend as (...args: never[]) => unknown,
	'method:reverse': queryReverse as (...args: never[]) => unknown,
	'method:skipWhile': querySkipWhile as (...args: never[]) => unknown,
	'method:takeWhile': queryTakeWhile as (...args: never[]) => unknown,
	'method:skipLast': querySkipLast as (...args: never[]) => unknown,
	'method:takeLast': queryTakeLast as (...args: never[]) => unknown,
	'method:chunk': queryChunk as (...args: never[]) => unknown,
	'method:zip': queryZip as (...args: never[]) => unknown,
	'method:defaultIfEmpty': queryDefaultIfEmpty as (...args: never[]) => unknown,
	'array:skipWhile': ((upstream: Iterable<unknown>, op: { predicate: (e: unknown) => boolean }) =>
		runSkipWhile(upstream, op.predicate)) as (...args: never[]) => unknown,
	'array:takeWhile': ((upstream: Iterable<unknown>, op: { predicate: (e: unknown) => boolean }) =>
		runTakeWhile(upstream, op.predicate)) as (...args: never[]) => unknown,
	'array:reverse': runReverse as (...args: never[]) => unknown,
	'array:skipLast': ((upstream: Iterable<unknown>, op: { n: number }) =>
		runSkipLast(upstream, op.n)) as (...args: never[]) => unknown,
	'array:takeLast': ((upstream: Iterable<unknown>, op: { n: number }) =>
		runTakeLast(upstream, op.n)) as (...args: never[]) => unknown,
	'array:append': ((upstream: Iterable<unknown>, op: { entry: unknown }) =>
		runAppend(upstream, op.entry)) as (...args: never[]) => unknown,
	'array:prepend': ((upstream: Iterable<unknown>, op: { entry: unknown }) =>
		runPrepend(upstream, op.entry)) as (...args: never[]) => unknown,
	'array:concatAfter': ((upstream: Iterable<unknown>, op: { other: Iterable<unknown> }) =>
		runConcatAfter(upstream, op.other)) as (...args: never[]) => unknown,
	'array:defaultIfEmpty': ((
		upstream: Iterable<unknown>,
		op: { dft?: unknown; hasDefault: boolean }
	) => runDefaultIfEmpty(upstream, op.dft, op.hasDefault)) as (...args: never[]) => unknown,
})
