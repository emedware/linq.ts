# Design

## Context

Current Knex ./cache re-exports setup, server, and HTTP handlers. Its core protocol is already optional under core/cache-sync. The IDB cache entry intentionally contains local table behavior. Sheets and PostgREST provide injectable HTTP transports and direct LINQ roots, while MongoDB direct access uses its driver. Planned adapters currently mix setup/server assets and client exports under cache barrels. See proposal.md for motivation.

## Goals / Non-Goals

Allow independent client, direct-access, and server consumption through explicit package entries. Local cached-table query behavior remains an intentional local dependency. This change addresses dependency graphs and public packaging rather than synchronization semantics.

## Decisions

### Canonical entries

| Package entry | Role and runtime |
|---|---|
| provider default | Existing direct LINQ queries and supported CRUD, runtime documented per provider |
| provider/cache | Browser-safe remote push/pull client where supplied |
| provider/cache-server | Server adapters, handlers, tracking setup, maintenance, and deployment asset access |
| core/cache-sync | Serializable synchronization contracts and protocol helpers |
| core/cache-http | Generic injected-fetch push/pull client for HTTP-backed adapters |
| core/cache-http-server | Framework-neutral HTTP server handler helpers |
| google-sheets/coordination | Browser-capable coordinator client and contracts |
| google-sheets/coordinated-provider | Explicit direct LINQ integration using coordination |
| google-sheets/coordination-server | Apps Script implementation, trusted handlers, setup and deployment assets |
| idb/cache | Local cached tables and explicit synchronization orchestration |
| idb/cache-auto | Optional automatic synchronization module |

Knex and MongoDB expose their driver-backed synchronization implementations under cache-server. Their browser clients can use core/cache-http without importing the backend package. Backend-specific cache clients are provided only when they add actual protocol behavior. PostgREST/cache carries fetch RPC calls, while cache-server carries SQL rendering, installation and administration. Sheets/cache carries fetch push/pull calls, while cache-server carries trusted handlers and companion-sheet setup/maintenance.

### One-way dependency graphs

Extract shared HTTP request/error/auth utilities into transport-only modules before reusing them. Client entries import contracts and transport modules directly, bypassing default barrels. Server entries reuse low-level drivers and protocol helpers without importing the direct LINQ provider implementation. Sheets shares trusted server primitives internally across coordination and synchronization, with an explicit optional coordinated-provider integration. No circular public barrel imports.

Distinguish a server driver dependency from the LINQ adapter. Knex synchronization legitimately depends on Knex itself, and Mongo synchronization legitimately uses MongoDB handles. Browser HTTP consumers depend on neither driver. Existing package-level required dependencies are not automatically removed by adding subpaths. Document installed dependency requirements and keep browser runtime graphs free of those imports. If a browser entry's declaration graph requires driver types, extract neutral client types and use server-only types from server entries.

### Compatibility and migration

Keep the already-published Knex/cache path as a deprecated server-only alias to cache-server for the current compatibility window. It remains explicitly documented as server-only and must not grow client exports. Browser examples use core/cache-http. This is the single legacy naming exception, with future removal requiring a separately approved breaking release. New adapters use the canonical mapping immediately.

Preserve any existing published fetch helper name through a client-only re-export at its previous location only if that location already has a client-safe graph. A mixed server path remains server-only and is never the browser import recommendation. Do not remove published exports silently. Read current public exports during implementation and document each retained compatibility alias.

### Verification and planning ownership

Use packed fixtures so path mappings cannot hide export errors. Bundle a live use of describe/pull/push with browser platform settings and inspect module graphs, not byte-size thresholds alone. Reject direct provider source, compiler/parser modules, server asset loaders, and drivers in client graphs. Load ESM and CJS entries independently without tree shaking, and resolve client declarations under NodeNext and Bundler without skipLibCheck. Also verify root imports exclude synchronization modules.

This change owns shared contracts, generic HTTP placement, current Knex migration, and common boundary tooling. Each planned adapter owns its canonical exports and invokes those checks. Planned writable providers reference the same capability so adding CRUD cannot leak synchronization through their default barrels. Auto-sync owns its separate opt-in browser entry. DuckDB's direct-only entry references the rule prospectively without acquiring a new sync feature.

## Risks / Trade-offs

- Compatibility keeps a legacy server-only cache path temporarily. Mark its runtime and canonical replacement prominently.
- Similar transport helper needs can create duplicate clients. Reuse core/cache-http and backend-neutral utility leaves.
- Declaration references can retain unwanted dependencies even with runtime separation. Inspect and typecheck packed client declarations independently.
- Multiple in-flight changes can disagree on exports. Make the capability a shared acceptance dependency and update their proposal, design, spec, and tasks together.

## Migration Plan

Land shared boundary checks and generic HTTP entries, add canonical Knex server exports and compatibility documentation, then let adapter changes implement their own surfaces. Update docs-site and packed examples to show direct-only, sync-client-only, and server-only imports. Preserve archived planning history. The new capability is proposed in this change's delta and becomes normative on archive.
