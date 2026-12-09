// Knex cross-source entry: `@linq.ts/knex/join-across` (Task 3.3).
//
// One import enables both sides: the core runner (`@linq.ts/core/join-across`)
// plus the Knex pushdown hooks patched onto `KnexQueryable.prototype`.
// The default `@linq.ts/knex` bundle carries no pushdown machinery.
import '@linq.ts/core/join-across'
import { installKnexJoinPushdown } from './join-across'

installKnexJoinPushdown()

export { KnexQueryable, KnexStore, KnexTable } from './index'
export { installKnexJoinPushdown } from './join-across'
