# @linq.ts/idb changelog

## 0.1.2 (unreleased)

- Added `BrowserCachedStore` in `/cache`. It partitions local tables by store and point of view, coalesces offline edits and remaps temporary IDs and foreign keys when the server accepts a push.
- Pulls stage remote changes. Conflicts block pushes until callers choose local, remote or replacement values. Status subscriptions expose pending writes, conflicts and required resets. Cached views also signal changes to Core’s `watch`.
- Pushes now journal the exact request before dispatch. After a reload, use `recoverDurable()` to replay the same batch against a compatible server. The `/durable-batches` entry exposes IndexedDB storage for other batch executors.
- Added `startAutoSync` in `/cache-auto` for startup, reconnect and visibility changes, with optional polling and debounced pushes. Tabs coordinate a single leader and retries respect unresolved conflicts.
- Provider transactions commit staged changes across stores in one native transaction. Use `runSharedIdbTransaction` from `/shared` for direct access.
- Native IndexedDB queries now implement Core 0.1.2’s sequence interface and explicitly reject unsupported operations such as `chunk` and `zip` before scanning rows.
- Requires `@linq.ts/core` `^0.1.2` for the new sequence methods. Later 0.1.x patches are accepted automatically.
