# Spec Delta

## MODIFIED Requirements

### Requirement: Completion scope decided in this change

The system SHALL provide member completion and type hover for clause-visible bindings in supported reads and writes, including joins, grouping, continuations, and statically resolved nested property paths. Completion SHALL handle incomplete member expressions and replace only the partial property name. Diagnostics SHALL retain existing runtime-compatible messages.

#### Scenario: Scope decision is explicit
- **WHEN** the change is applied
- **THEN** hover and member completion ship for supported scopes instead of being deferred.

#### Scenario: Variable and member hovers
- **WHEN** hovering `u` or `age` in `from u in ${users} where u.age > 18 select u` with `users: User[]`
- **THEN** hover identifies `u: User` or `u.age: number` respectively and highlights the hovered token.

#### Scenario: Incomplete member completion
- **WHEN** requesting completion at `u.` or `u.na` in a supported expression with a known source type
- **THEN** completion offers the source's members with a replacement range limited to the partial member, leaving `u.` and surrounding query text intact.

### Requirement: Placeholder-aware member checking for single-from queries

The system SHALL resolve source element types and check members against bindings visible at each expression position across reads and writes. Unknown members of known types SHALL receive runtime-compatible diagnostics. Value-position placeholders SHALL remain opaque and SHALL NOT be evaluated. An unresolved binding SHALL NOT suppress checks for other known bindings.

#### Scenario: Unknown member diagnosed with inferred type

- **WHEN** editing `` lq`from u in ${users} where u.nam != 'x' select u` `` with `users: User[]`
- **THEN** the editor reports the same unknown-identifier message the runtime tag throws for `u.nam`.

### Requirement: Comparison operand-type checking for single-from queries

The system SHALL compare known member types against literal comparison operands across supported scopes and nested property paths, reporting definite mismatches naming both types. It SHALL skip opaque value placeholders and comparisons whose unknown or union types do not establish a definite mismatch.

#### Scenario: Mismatched comparison diagnosed

- **WHEN** editing `` lq`from u in ${users} where u.age != 'Finance' select u` `` with `age: number`
- **THEN** the editor reports a type-mismatch diagnostic naming `number` vs `string`, while `where u.age != ${threshold}` reports nothing (placeholder is opaque).

### Requirement: Shared supported editor scopes

Diagnostics, hover, and member completion SHALL share clause-local bindings and structured types for reads and supported writes. Additional sources, joins, let bindings, grouping, and continuations SHALL follow runtime visibility rules. Unresolved expressions SHALL produce no invented types while preserving feedback for independently known bindings.

#### Scenario: Write target and source members
- **WHEN** requesting member completion or hover for a target or source variable visible in a supported write clause
- **THEN** feedback uses that variable's own target or source element type.

#### Scenario: Unknown type and unsupported scope
- **WHEN** one source cannot be resolved in an otherwise analyzable query
- **THEN** the service omits invented information for that source, retains feedback for known bindings, and continues syntax diagnostics.

#### Scenario: Unresolvable first source degrades to syntax-only
- **WHEN** the initial `from` source itself cannot be resolved (no binding in the query has a known type)
- **THEN** the shared analysis returns null for that template and diagnostics degrade to the syntax-only path, exactly as the legacy unknown-source fallback; per-binding unknown isolation applies only once at least one binding carries a known type.
- **Rationale:** with zero known bindings the scope graph cannot attribute any member to a type, so any structured diagnostic would be invented; the syntax layer remains authoritative, preserving the `analyzeTemplate(body, () => null) === null` contract.

#### Scenario: Bare unknown identifiers stay single-sourced
- **WHEN** a bare unknown identifier (for example `x` in `where x > 0`) is reported
- **THEN** exactly one diagnostic is produced, owned by the syntax validation layer; the structured type layer SHALL NOT report bare identifiers, only member-path unknowns whose base binding is visible and whose type is known.
- **Rationale:** the syntax layer (`validateSourceWithRanges`, sharing the runtime `checkIdents` scope rules) already reports unknown identifiers in every scope including join keys; a second structured report for the same token is a duplicate, not added coverage.

#### Scenario: Flat display strings are display-only
- **WHEN** a legacy flat member map describes a property with a display string (for example `address: "{ city: string; }"`)
- **THEN** that display string SHALL be rendered as-is and SHALL NOT be parsed to recover nested members; a nested path through such a property resolves to unknown, and unknown SHALL NOT be reported as a missing property.
- **Rationale:** display strings are lossy renderings, not types; treating them as proof that a nested member is missing produces false positives for valid queries. Nested resolution requires structured handles (TypeScript adapter or schema adapter).

#### Scenario: Rich adapter is the shared plugin source
- **WHEN** the editor plugin analyzes a read template with a TypeScript program available
- **THEN** diagnostics, hover, completion, and completion details SHALL all consume one shared per-template structured analysis built from the TypeScript adapter; legacy flat analysis SHALL NOT run first for reads, because a non-null legacy result can be incomplete (nested paths, wrong clause scope) while appearing authoritative.
- **Rationale:** ordering structured analysis as a fallback after legacy analysis preserves the integration gap the fallback was meant to close: passing legacy results suppress the richer correct results.

## ADDED Requirements

### Requirement: Clause-local scope transitions

The service SHALL determine visible bindings at each expression position using runtime scope rules. A declaration SHALL become visible only where allowed. Select/group continuations SHALL replace earlier bindings, while group joins SHALL retain outer bindings and expose a collection alias after the join.

#### Scenario: Multiple sources and let bindings
- **WHEN** a query contains `from u in ${users} from item in u.items let label = item.name select label`
- **THEN** `item` has the collection element type, `label` has the inferred name type, and neither binding is offered before its declaration.

#### Scenario: Join keys and result scope
- **WHEN** a query joins typed users and departments with `on u.deptId equals d.id`
- **THEN** each key uses its runtime-permitted bindings and later clauses expose both user and department members with their own types.

#### Scenario: Group join visibility
- **WHEN** `join d in ${departments} on u.deptId equals d.id into matches` precedes a later clause
- **THEN** that clause exposes `u` and the collection `matches`, and does not expose the consumed join variable `d`.

#### Scenario: Select continuation resets scope
- **WHEN** `select { title: u.name } into row` is followed by `where row.title != '' select row`
- **THEN** `row.title` resolves as string and the earlier `u` binding is unavailable.

#### Scenario: Reused binding name
- **WHEN** a continuation declares a name previously used before the scope reset
- **THEN** references after the reset resolve to the continuation declaration and cannot be confused with the earlier binding.

### Requirement: Structured projection and grouping types

The service SHALL preserve statically known types through variable aliases, literal and object projections, receiver shorthand, collection elements, and grouping continuations. Group keys, elements, and language-supported aggregate results SHALL reflect their input types. Unsupported expressions SHALL yield unknown only for the affected result.

#### Scenario: Nested projection
- **WHEN** a continuation projects `{ profile: u.address, name: u.name }` into `row`
- **THEN** completion and hover on `row.profile.city` retain the address member type while `row.name` retains its independent type.

#### Scenario: Group key and aggregates
- **WHEN** users are grouped by a known department key into `g`
- **THEN** `g.key` has the key type, `g.count()` has numeric result type, and supported aggregate selectors resolve their element parameter against the grouped element type.

#### Scenario: Left join element
- **WHEN** a group join is consumed through `from d in matches.DefaultIfEmpty()`
- **THEN** the service retains the department member structure and the null-extension information defined by the runtime, without claiming an always-present department.

### Requirement: Nested member resolution

The service SHALL resolve static property paths segment by segment, preserving object, collection, union, nullable, and unknown types. Union completion SHALL offer members valid across all known non-null alternatives. Nullable state SHALL remain visible in hover. Dynamic computed access and unsupported calls SHALL NOT acquire invented result types.

#### Scenario: Incomplete nested member
- **WHEN** requesting completion at `u.address.ci` with a known address type
- **THEN** completion offers address members and replaces only `ci`; hover on `city` shows its property type.

#### Scenario: Unknown nested member
- **WHEN** a known address type lacks `ctiy` in `u.address.ctiy`
- **THEN** the diagnostic identifies that property occurrence and does not blame a different object with a same-named property.

#### Scenario: Union and optional member
- **WHEN** a member path has optional or union-valued intermediate types
- **THEN** hover retains nullability and alternatives, suggestions include only safely shared members, and uncertain comparisons produce no definite mismatch diagnostic.

#### Scenario: Recursive type
- **WHEN** a source type recursively refers to itself
- **THEN** member lookup remains bounded and resolves requested paths without eagerly expanding the entire recursive type.

### Requirement: Identity-safe scope consumers

Existing definition, spelling-fix, and rename features SHALL consume the same clause-local binding and property identities as diagnostics. They SHALL preserve their existing supported behavior and SHALL decline ambiguous new targets rather than emit edits based on spelling alone. Output aliases SHALL remain distinct from referenced source properties.

#### Scenario: Continuation rename isolation
- **WHEN** an existing rename request encounters a reused binding name across a continuation boundary
- **THEN** it either returns edits exclusively for the identified binding or declines the target; it never edits the other binding by spelling.

#### Scenario: Nested property identity
- **WHEN** two nested objects have unrelated properties with the same spelling
- **THEN** any navigation or rename result uses the resolved property's declaration identity or declines if identity cannot be established.

### Requirement: Host-independent analysis

A shared analysis interface SHALL accept query bodies and host-supplied structured type information without requiring a TypeScript server, Node APIs, or evaluating query/interpolation code. The TypeScript adapter and a schema-only host SHALL obtain equivalent diagnostics, completions, and hovers for equivalent source types.

#### Scenario: Schema-only consumer
- **WHEN** a browser-compatible consumer supplies users and departments schemas for a joined query
- **THEN** the shared analysis returns the same clause visibility and member types as the TypeScript adapter for equivalent declarations, without loading the TypeScript compiler.
