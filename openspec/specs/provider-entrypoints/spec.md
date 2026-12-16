# provider-entrypoints Specification

## Purpose

Defines independently consumable provider and synchronization entry points, with browser/server dependency boundaries verified through packed consumers.

## Requirements

### Requirement: Independent direct and synchronization imports

Providers offering direct LINQ access and synchronization SHALL expose separate public entries. Direct entries SHALL exclude synchronization implementations from runtime import graphs. Synchronization entries SHALL exclude remote query builders, lambda parsers, and CRUD provider implementations. Shared protocol and low-level transport modules SHALL remain independently reusable.

#### Scenario: Sync-only consumer
- **WHEN** a consumer imports only a remote push/pull client
- **THEN** its runtime graph excludes the direct provider and query compiler.

#### Scenario: Direct-only consumer
- **WHEN** a consumer imports only direct LINQ access
- **THEN** its runtime graph excludes synchronization clients, tracking, and handlers.

### Requirement: Browser client and server separation

Browser-capable synchronization clients SHALL expose a client entry distinct from server handlers, database adapters, setup, maintenance, and deployment assets. Importing that client SHALL require no Node globals, database driver initialization, server credentials, or direct-provider instances.

#### Scenario: Sheets browser client
- **WHEN** a browser imports the Sheets push/pull transport
- **THEN** the import works without the Sheets LINQ provider, Apps Script server bundle, or deployment tooling.

#### Scenario: Database-backed HTTP client
- **WHEN** a browser connects to a Knex or MongoDB synchronization endpoint
- **THEN** its bundle contains HTTP/protocol client code and no database driver or server implementation.

### Requirement: Runtime-specific integration entries

Code combining coordination with direct CRUD SHALL have an explicit integration entry. The coordination client SHALL be usable by push/pull independently. Local cached-table and auto-sync modules SHALL remain separately opt-in, with their local query dependencies documented.

#### Scenario: Coordinated Sheets sync
- **WHEN** a consumer uses synchronization with coordination
- **THEN** it need not import the coordinated direct-LINQ integration.

#### Scenario: Local cache consumer
- **WHEN** a consumer imports the IndexedDB cached store
- **THEN** local table execution is available while remote provider implementations remain absent.

### Requirement: Export and dependency contracts

Canonical entries SHALL declare runtime support and corresponding types and ESM/CJS conditions where the package supports them. Client declaration graphs SHALL exclude server-only types. Compatibility aliases SHALL be documented with their runtime and migration path. Entry separation SHALL hold without relying solely on unused-export tree shaking.

#### Scenario: CommonJS consumer
- **WHEN** a consumer requires the canonical client entry
- **THEN** it loads only the client dependency graph.

#### Scenario: Type-only consumer
- **WHEN** a browser TypeScript project imports client types
- **THEN** type resolution does not require server-only dependency declarations.

### Requirement: Consumer verification

Package checks SHALL verify real packed consumer imports, browser bundling, ESM/CJS loading, declaration resolution, and absence of forbidden modules in each entry graph. Client-only fixtures SHALL run without remote-provider instances or server credentials.

#### Scenario: Forbidden re-export
- **WHEN** a client barrel re-exports a server setup helper
- **THEN** the boundary check fails even if an optimizing bundler would remove the unused export.
