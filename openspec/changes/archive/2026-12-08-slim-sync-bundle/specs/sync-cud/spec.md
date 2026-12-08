# Spec Delta

## ADDED Requirements

### Requirement: Sync entry resolves sync-only runners

The system SHALL provide a sync-only core import path such that bundling it pulls the sync runners and roots without the async stack.

#### Scenario: No async imports from sync entry

- **WHEN** the sync-only entry is bundled for the fixture
- **THEN** the output contains `SyncMemStore`, `SyncMemTable`, `DirectQueryable` (or its lean successor), and the sync direct runners, and contains none of `AStore`, `ATable`, `MemQueryable`, `MemStore`, `MemTable`, `MemTransaction`, `BoundTable`, `runTransaction`.

#### Scenario: Public sync API unchanged

- **WHEN** existing sync consumers import `from`, `fromScalar`, `SyncMemStore`, `SyncMemTable`, `SyncQueryable`
- **THEN** signatures and sync semantics (writable object/scalar tables, read-only otherwise, sync terminals, async-source rejection before mutation) are unchanged.
