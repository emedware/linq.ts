---
name: collection-recipes
description: Copyable in-memory collection recipes (dedup, join, group, reconcile, flatten, paging) over @linq.ts/core/sync with narrow feature imports. Use when transforming arrays or Sets without a database.
---

# Collection Recipes Skill

Sync-first queries over in-memory rows. Default to `@linq.ts/core/sync` roots
and narrow side-effect imports — never the full umbrella unless measured.

## 1. First query (no plugin)

```ts
import { from } from '@linq.ts/core/sync'

const names: string[] = from(users)
  .where((u) => u.age > 25)
  .select((u) => u.name)
  .toArray() // plain array, immediately
```

## 2. Pick the narrow import

- `mem-order` — `orderBy`/`thenBy` (paging needs it; order first — paging without order is nondeterministic)
- `mem-set` — `distinct`/`union`/`intersect`/`except` (+`By` keyed variants, value equality)
- `mem-group` — `groupBy`/`countBy`/`aggregateBy`/`toLookup`
- `mem-join` — local `join`/`groupJoin`
- `mem-aggregate` — `sum`/`avg`/`min`/`max`/`aggregate`
- `mem-sequence` — `concat`/`selectMany`/`chunk`/`zip`/`skipWhile`/`takeWhile`/…
- Writes: `mem-insert` / `mem-update` / `mem-delete` / `mem-merge` (+`Get` twins)
- Full umbrella `@linq.ts/core/mem` only when several families are genuinely used

Without its family, the op throws naming the exact import before reading anything.

## 3. Recipes

See `references/cookbook.md` for the six verified recipes (fixed inputs, expected
outputs, mutation labels, native equivalents for deduplication and flattening).
Representative task: deduplicate `users` by `email` keeping the first row per key,
then verify with `examples/recipe-dedup.ts`.

## 4. Semantics cheatsheet

- Laziness: composing runs nothing; terminals pull.
- Repeated enumeration: arrays/Sets re-read live backing; generators are one-shot — recreate the source to repeat.
- Value equality (`stableKey`), never reference identity.
- Sync terminals return plain values; async roots return promises.
- Reads never mutate; write recipes are labeled MUTATES.

## 5. Optional compiled `lq`

`lq` is optional sugar. For compiled bundles, point at the existing
`lq-build` skill (`@linq.ts/lq`, package-qualified discovery) — never bundle the
runtime for an ordinary collection app.
