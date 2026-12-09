/**
 * Runtime-neutral emit helpers for compiled `lq` write templates.
 *
 * Emitted code calls these instead of importing `@linq.ts/lq` at runtime,
 * so fully compiled templates bundle no parser code.
 * Guards mirror the `buildWriteSource` runtime diagnostics exactly.
 */

import type { WriteCommandOptions } from '@linq.ts/core'
import { MemStore, WriteOnlyQueryable } from '@linq.ts/core'
import { autoWrapTarget } from './emit-common'

export {
	assertLqReadableSource,
	assertLqWriteScope,
	assertLqWriteTarget,
	autoWrapTarget,
	gotLqValueLabel,
	readLqEmitMergeSource,
	readLqEmitSource,
	wrapLqWriteTarget,
} from './emit-common'
export * from './emit-read'
export { WriteOnlyQueryable }

/** Lazy write command sharing `WriteOnlyQueryable` single-execution semantics. */
export function constructLqEmitWrite<Output>(args: {
	target: {
		executeCommand: (command: never) => Promise<number>
		supportsReturning: () => boolean
		executeCommandReturning: (command: never) => Promise<readonly Output[]>
	}
	command: (
		options: WriteCommandOptions
	) => Record<string, unknown> | Promise<Record<string, unknown>>
	source?: unknown
	pending?: { options: WriteCommandOptions | null }
}): WriteOnlyQueryable<Output> {
	const pending = args.pending ?? { options: null }
	const target = autoWrapTarget(args.target, MemStore.instance.from.bind(MemStore.instance)) as {
		executeCommand: (command: never) => Promise<number>
		supportsReturning: () => boolean
		executeCommandReturning: (command: never) => Promise<readonly Output[]>
	}
	return new WriteOnlyQueryable<Output>(
		{
			runCount: async (): Promise<number> => {
				const options = pending.options ?? {}
				const command = (await args.command(options as WriteCommandOptions)) as never
				return target.executeCommand(command)
			},
			runRows: async (): Promise<readonly Output[]> => {
				const options = pending.options ?? {}
				if (!target.supportsReturning()) {
					throw new Error(
						`lq write: toArray() is not supported on this target — the provider cannot produce returning row snapshots for this command; use count()/await instead.`
					)
				}
				const command = (await args.command(options as WriteCommandOptions)) as never
				return target.executeCommandReturning(command) as unknown as Promise<readonly Output[]>
			},
		},
		{ pendingWriteOptions: pending }
	)
}
