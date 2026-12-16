# Spec Delta

## MODIFIED Requirements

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
