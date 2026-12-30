# @linq.ts/knex changelog

## 0.1.2 (unreleased)

- Added `setupCacheTracking` in `/cache-server` for SQLite and PostgreSQL. Run it before enabling sync to install metadata and triggers that track inserts, updates and deletes.
- Added `KnexCacheServer` and HTTP handlers for cache pulls and pushes. The host supplies authentication and routing. Browser clients import the transport from `@linq.ts/core/cache-http`. The deprecated `/cache` alias is server-only.
- Push receipts commit with accepted writes. Repeated batch IDs return the recorded outcome, and expired requests are rejected to prevent duplicate writes.
- Aligned sequence methods with Core 0.1.2. SQL queries reject unsupported operations such as `chunk` and `zip` before execution. Client-side rows can use the memory implementations.
- Requires `@linq.ts/core` `^0.1.2` for the new sequence methods. Later 0.1.x patches are accepted automatically.
