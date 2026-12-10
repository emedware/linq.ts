/**
 * `mem-sequence` feature installer (`@linq.ts/core/mem-sequence`).
 *
 * Side-effect module: registers sequence-operation handlers behind the
 * parser-free registry. Importing it once enables `concat`/`append`/
 * `prepend`/`reverse`/`skipWhile`/`takeWhile`/`skipLast`/`takeLast`/`chunk`/
 * `zip`/`defaultIfEmpty` on both memory flavors. Idempotent and
 * order-independent.
 */
import { installMemFeature } from './mem-features'
import {
	runAppend,
	runChunk,
	runConcatAfter,
	runDefaultIfEmpty,
	runPrepend,
	runReverse,
	runSkipLast,
	runSkipWhile,
	runTakeLast,
	runTakeWhile,
	runZip,
} from './mem-sequence-impl'

installMemFeature('mem-sequence', {
	'method:concat': runConcatAfter as (...args: never[]) => unknown,
	'method:append': runAppend as (...args: never[]) => unknown,
	'method:prepend': runPrepend as (...args: never[]) => unknown,
	'method:reverse': runReverse as (...args: never[]) => unknown,
	'method:skipWhile': runSkipWhile as (...args: never[]) => unknown,
	'method:takeWhile': runTakeWhile as (...args: never[]) => unknown,
	'method:skipLast': runSkipLast as (...args: never[]) => unknown,
	'method:takeLast': runTakeLast as (...args: never[]) => unknown,
	'method:chunk': runChunk as (...args: never[]) => unknown,
	'method:zip': runZip as (...args: never[]) => unknown,
	'method:defaultIfEmpty': runDefaultIfEmpty as (...args: never[]) => unknown,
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
