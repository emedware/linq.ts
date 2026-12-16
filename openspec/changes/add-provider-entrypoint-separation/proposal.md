# Proposal

## Why

Applications need to use push/pull transports independently of direct LINQ query and CRUD implementations. Browser clients must be able to import a Sheets or HTTP synchronization client without incorporating provider compilers, database drivers, server handlers, or deployment machinery.

## What Changes

- Establish a shared provider-entrypoints capability governing independent direct-access, synchronization-client, synchronization-server, and coordination entries.
- Standardize browser-capable push/pull clients under ./cache and server/setup/maintenance implementations under ./cache-server. Keep direct LINQ access in the existing default provider entry.
- Put protocol-neutral fetch transport in an optional core/cache-http client entry and separate HTTP server helpers into a server entry.
- Split Sheets coordination into coordination client, coordinated-provider integration, and coordination-server entries.
- Migrate current Knex mixed cache exports with a documented server-only compatibility alias while providing canonical separated entries.
- Reference the shared capability from planned adapters, writable providers, and optional browser auto-sync work, with packed ESM/CJS/type and browser bundle graph verification.

## Capabilities

### New Capabilities

- `provider-entrypoints`: Independent import surfaces and dependency graphs for direct provider access, synchronization, coordination, and server tooling.

### Modified Capabilities

None. This adds cross-provider packaging requirements while preserving existing query and synchronization behavior.

## Impact

Planning covers core HTTP transport placement, current Knex cache packaging, provider package exports/build configuration, future MongoDB/PostgREST/Sheets entries, optional IDB auto-sync, packed-consumer fixtures, docs-site import guidance, and planned-change references. Direct database adapters remain server runtimes, while HTTP transports support browsers. Package installation dependencies and runtime/bundle dependencies are documented separately. Existing published imports receive a migration path.
