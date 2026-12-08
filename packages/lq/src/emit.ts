/**
 * Runtime-neutral emit helpers for compiled `lq` write templates.
 *
 * Emitted code calls these instead of importing `@linq.ts/lq` at runtime,
 * so fully compiled templates bundle no parser code.
 * Guards mirror the `buildWriteSource` runtime diagnostics exactly.
 */

import type { WriteCommandOptions } from '@linq.ts/core'
import { WriteOnlyQueryable } from '@linq.ts/core'

export {
	assertLqReadableSource,
	assertLqWriteScope,
	assertLqWriteTarget,
	gotLqValueLabel,
	readLqEmitMergeSource,
	readLqEmitSource,
} from './emit-common'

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
	return new WriteOnlyQueryable<Output>(
		{
			runCount: async (): Promise<number> => {
				const options = pending.options ?? {}
				const command = (await args.command(options as WriteCommandOptions)) as never
				return args.target.executeCommand(command)
			},
			runRows: async (): Promise<readonly Output[]> => {
				const options = pending.options ?? {}
				if (!args.target.supportsReturning()) {
					throw new Error(
						`lq write: toArray() is not supported on this target — the provider cannot produce returning row snapshots for this command; use count()/await instead.`
					)
				}
				const command = (await args.command(options as WriteCommandOptions)) as never
				return args.target.executeCommandReturning(command) as unknown as Promise<readonly Output[]>
			},
		},
		{ pendingWriteOptions: pending }
	)
}
