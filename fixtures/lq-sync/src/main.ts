/**
 * Read fixture: `from`/`orderby`/`select` over in-memory sets via
 * `@linq.ts/core/sync`, then display the result. Applied per
 * `packages/lq/skills/build/SKILL.md` §3 (fake-sync pattern): the plugin
 * compiles the template away; no `@linq.ts/lq` runtime import.
 *
 * Read-only on purpose — no CUD (insert/update/delete) here. The default
 * bundle must carry no CUD machinery (asserted in `scripts/report-sizes.mjs`);
 * the `+mem-cud` write variant lives in `src/main-cud.ts`.
 */
const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(lq`from n in ${source} orderby n select n`.toArray().join(','))

// Module marker: keeps this entry's top-level `const source` out of the
// shared global script scope so `main-cud.ts` can declare its own.
export {}
