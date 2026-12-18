## MODIFIED Requirements

### Requirement: POV binding
Automatic sync SHALL run only for the partition active at trigger time and SHALL remain bound to that partition's POV. Switching POV SHALL stop automatic work for the previous partition in that tab and SHALL NOT leak responses across partitions.

An automatic run that completes after its partition or leadership changes SHALL leave the current partition’s retry state untouched.

#### Scenario: POV switch during auto-sync
- **WHEN** the POV changes while an automatic sync is in flight
- **THEN** the response updates only its originating partition, and subsequent automatic syncs target the new partition

#### Scenario: Failure after POV switch
- **WHEN** an automatic run fails after the tab switches POV
- **THEN** the failure schedules no automatic work for the newly active partition.
