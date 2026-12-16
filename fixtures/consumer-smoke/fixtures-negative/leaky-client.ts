// Negative fixture (add-provider-entrypoint-separation 3.2): a would-be
// browser client barrel that re-exports a server setup helper. The packed
// boundary check must reject this graph even though an optimizing bundler
// could tree-shake the unused server export away. Do not "fix" imports here.
export { setupCacheTracking } from '@linq.ts/knex/cache-server'

import { createFetchCacheTransport } from '@linq.ts/core/cache-http'

// biome-ignore lint/suspicious/noConsole: negative fixture must reference its imports
console.log(typeof createFetchCacheTransport)
