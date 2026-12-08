import type { SyncLqTag, SyncMemTable } from '@linq.ts/lq/sync-types'

/**
 * Fake-sync `lq` surface per `packages/lq/skills/build/SKILL.md` §3.
 * The build plugin (compile mode) erases every template at build time, so
 * this global needs no runtime value in bundled output. `globalThis.lq` is
 * assigned only for uncompiled dev paths.
 */
declare global {
	const lq: SyncLqTag
}

export type { SyncMemTable }
