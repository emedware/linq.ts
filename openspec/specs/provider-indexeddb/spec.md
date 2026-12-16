# provider-indexeddb Specification

## Purpose

Lets browser apps run the same LINQ surface over IndexedDB object stores — deferred queries with IDBKeyRange pushdown where possible and client-side fallback elsewhere, plus store writes.

## Requirements

### Requirement: Store-rooted deferred queries

The system SHALL provide an IndexedDB provider whose `from<Entry>(storeName)` returns a deferred `Queryable<Entry>` over that object store, composing `where/select/orderBy/thenBy/skip/take/distinct/join/groupBy/groupJoin/set-ops/aggregates/materializers` without I/O until a terminal executes.

#### Scenario: Filtered projection over a store

- **WHEN** running `provider.from<User>('users').where(u => u.age > 25).select(u => u.name).toArray()`
- **THEN** the result equals the in-memory provider result for the same rows.

#### Scenario: Deferred until terminal

- **WHEN** composing `provider.from('users').where(...).take(10)` with no terminal
- **THEN** no IndexedDB transaction or request is opened.

### Requirement: Key-range pushdown with client-side fallback

The system SHALL lower equality and range predicates on the store's keyPath or a declared index to `IDBKeyRange` (`only/bound/lowerBound/upperBound`) and open the cursor on that key range or index, while all other predicates, projections, orderings, joins, and groupings execute client-side with identical semantics to the in-memory provider.

#### Scenario: Key-range equality uses the index

- **WHEN** running `provider.from<User>('users').where(u => u.id === 3).toArray()` where `id` is the keyPath
- **THEN** the provider opens the cursor with `IDBKeyRange.only(3)` and returns the matching row.

#### Scenario: Non-indexed predicate falls back client-side

- **WHEN** running `provider.from<User>('users').where(u => u.age > 25 && u.department !== 'HR').toArray()` with no age index
- **THEN** the result matches `from(seedRows).where(pred).toArray()` exactly (order, rows, and values).

#### Scenario: Missing index never fails silently

- **WHEN** a predicate references a field with no store index and no keyPath match
- **THEN** the provider falls back to a full-store cursor scan rather than throwing or returning partial rows.

### Requirement: Cursor streaming and ordering/paging

The system SHALL implement `toArray()` plus `Symbol.asyncIterator` cursor streaming that yields rows one-by-one without buffering the full store, and SHALL apply `orderBy/thenBy/skip/take` client-side over the cursor stream (documented: no server-side sort).

#### Scenario: Streaming without buffering

- **WHEN** iterating `for await (const row of provider.from('users').where(...).take(5))` with an early `break`
- **THEN** the cursor transaction aborts/closes without reading the remaining records.

#### Scenario: Ordered paging matches memory

- **WHEN** running `provider.from('users').orderBy(u => u.age).skip(2).take(3).toArray()`
- **THEN** the result equals the in-memory provider result for the same seed.

### Requirement: Aggregates and materializers parity

The system SHALL support `count/longCount/sum/avg/min/max/minBy/maxBy/any/all/contains/sequenceEqual/first/single/last/elementAt` and `toDictionary/toLookup/toHashSet/toList/cast/ofType` over IndexedDB with the same empty-sequence errors (`InvalidOperationException`) and value-equality semantics (`stableKey`) as the in-memory provider.

#### Scenario: Empty single throws

- **WHEN** running `provider.from('users').where(u => u.age > 1000).single()`
- **THEN** it throws `InvalidOperationException` with the same message as the in-memory provider.

#### Scenario: Set-op value equality

- **WHEN** running `provider.from('a').union(otherIterable).toArray()` and `distinct()` over object rows
- **THEN** duplicates collapse by `stableKey` value equality, matching the in-memory provider.

### Requirement: Store writes via readwrite transactions

The system SHALL provide CUD writes (`insert/update/patch/delete`) through native `readwrite` transactions, returning affected counts/rows with the same outcomes as `MemStore` for single-store operations. Declared object stores in one database SHALL support shared atomic transaction execution, including cache rows and metadata. Unsupported scopes spanning databases SHALL reject explicitly before mutation.

#### Scenario: Insert then query round-trip
- **WHEN** inserting rows via the provider CUD target and then running `provider.from('users').toArray()`
- **THEN** the queried rows equal the inserted rows (keyPath keys preserved).

#### Scenario: Cross-store atomic write
- **WHEN** a declared transaction writes business rows and cache metadata in one database
- **THEN** all changes commit together only after native completion.

#### Scenario: Cross-store rollback
- **WHEN** a later operation fails in that native transaction
- **THEN** all preceding writes in every participating object store roll back.

#### Scenario: Unsupported database scope
- **WHEN** a transaction requests object stores from separate databases
- **THEN** it rejects before mutation with an explicit scope error.

#### Scenario: Cross-store atomicity rejected
- **WHEN** a caller attempts a multi-store atomic write without declaring a supported shared database scope
- **THEN** the provider rejects explicitly before mutation and directs the caller to declare a supported scope.

### Requirement: Browser runtime with Node test polyfill

The system SHALL reference `globalThis.indexedDB` at runtime with no bundled polyfill, and SHALL throw an explicit error naming the missing global when `indexedDB` is unavailable; Node tests SHALL use `fake-indexeddb` as a devDependency only.

#### Scenario: No global in bare Node

- **WHEN** constructing the provider in Node without `fake-indexeddb` registered
- **THEN** the first query or write throws an error stating IndexedDB is unavailable and how to polyfill it in tests.
