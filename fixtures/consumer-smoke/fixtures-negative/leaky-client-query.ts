// Negative fixture (add-provider-entrypoint-separation 3.2): a would-be
// browser client barrel that re-exports the core query implementation.
// The packed boundary check must reject this graph — the sync client may
// contain ONLY core/cache-http + core/cache-sync, never the LINQ query
// surface, lambda parser, or provider compiler. Do not "fix" imports here.

import { from } from '@linq.ts/core'
import { createFetchCacheTransport } from '@linq.ts/core/cache-http'

export { from }

// biome-ignore lint/suspicious/noConsole: negative fixture must reference its imports
console.log(typeof createFetchCacheTransport, typeof from)
