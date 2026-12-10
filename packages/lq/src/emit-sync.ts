/**
 * Runtime-neutral SYNC emit helpers for compiled sync `lq` write templates.
 *
 * `constructLqEmitWriteSync` closes over `SyncWriteOnlyQueryable` directly,
 * exactly like the async `emit` helpers — no ctor param, no plugin splice.
 * Compiled sync writes look like compiled async writes, just sync.
 */

import type { SyncQueryable, WriteCommandOptions } from '@linq.ts/core/sync'
import { SyncMemStore, SyncWriteOnlyQueryable } from '@linq.ts/core/sync'

// Write templates also wrap raw targets, so retain the normal table factory.
export { from } from '@linq.ts/core/sync'

import {
	assertLqReadableSource,
	assertLqWriteScope,
	assertLqWriteTarget,
	autoWrapTarget,
	gotLqValueLabel,
	readLqEmitMergeSource,
	readLqEmitSource,
	wrapLqWriteTarget,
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
	const target = autoWrapTarget(
		args.target,
		SyncMemStore.instance.from.bind(SyncMemStore.instance)
	) as {
		executeCommand: (command: never) => number
		supportsReturning: () => boolean
		executeCommandReturning: (command: never) => readonly Output[]
	}
	return new SyncWriteOnlyQueryable<Output>(
		{
			runCount: (): number => {
				const options = pending.options ?? {}
				const command = args.command(options) as never
				return target.executeCommand(command)
			},
			runRows: (): readonly Output[] => {
				const options = pending.options ?? {}
				if (!target.supportsReturning()) {
					throw new Error(
						`lq write: toArray() is not supported on this target — the provider cannot produce returning row snapshots for this command; use count()/await instead.`
					)
				}
				const command = args.command(options) as never
				return target.executeCommandReturning(command)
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
	autoWrapTarget,
	gotLqValueLabel,
	readLqEmitMergeSource,
	readLqEmitSource,
	SyncWriteOnlyQueryable,
	wrapLqWriteTarget,
}
