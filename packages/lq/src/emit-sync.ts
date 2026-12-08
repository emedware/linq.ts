/**
 * Runtime-neutral SYNC emit helpers for compiled sync `lq` write templates.
 *
 * Mirrors `./emit.ts` but constructs `SyncWriteOnlyQueryable` (sync dispatch,
 * non-thenable) instead of the async `WriteOnlyQueryable`. The plugin emits
 * calls to this module for sync write templates, so sync bundles never retain
 * the async write class (`joinPending`/promise machinery).
 */

import type { SyncQueryable, SyncWriteOnlyQueryable, WriteCommandOptions } from '@linq.ts/core/sync'
import { SyncWriteOnlyQueryable as SyncWriteOnlyQueryableClass } from '@linq.ts/core/sync'
import {
	assertLqReadableSource,
	assertLqWriteScope,
	assertLqWriteTarget,
	gotLqValueLabel,
	readLqEmitMergeSource,
	readLqEmitSource,
} from './emit-common'

/** Lazy sync write command sharing `SyncWriteOnlyQueryable` single-execution semantics. */
export function constructLqEmitWriteSync<Output>(args: {
	target: {
		executeCommand: (command: never) => number
		supportsReturning: () => boolean
		executeCommandReturning: (command: never) => readonly Output[]
	}
	command: (options: WriteCommandOptions) => Record<string, unknown>
	source?: unknown
	pending?: { options: WriteCommandOptions | null }
}): SyncWriteOnlyQueryable<Output> {
	const pending = args.pending ?? { options: null }
	return new SyncWriteOnlyQueryableClass<Output>(
		{
			runCount: (): number => {
				const options = pending.options ?? {}
				const command = args.command(options) as never
				return args.target.executeCommand(command)
			},
			runRows: (): readonly Output[] => {
				const options = pending.options ?? {}
				if (!args.target.supportsReturning()) {
					throw new Error(
						`lq write: toArray() is not supported on this target — the provider cannot produce returning row snapshots for this command; use count()/await instead.`
					)
				}
				const command = args.command(options) as never
				return args.target.executeCommandReturning(command)
			},
		},
		{ pendingWriteOptions: pending }
	)
}

export type { SyncQueryable, WriteCommandOptions }
export {
	assertLqReadableSource,
	assertLqWriteScope,
	assertLqWriteTarget,
	gotLqValueLabel,
	readLqEmitMergeSource,
	readLqEmitSource,
}
