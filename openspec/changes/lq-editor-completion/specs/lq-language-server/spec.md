# Spec Delta

## MODIFIED Requirements

### Requirement: TS Server plugin factory with diagnostics

The system SHALL expose a TypeScript Server plugin factory (`create(info)`) that proxies `getSemanticDiagnostics`, validates configured-tag templates, and maps each error to its offending token or expression in the original document. When exact positions are unavailable it SHALL use the offending clause, falling back to the template only when no clause is locatable. Existing runtime-compatible diagnostic messages SHALL remain unchanged.

#### Scenario: Typo surfaces in VSCode Problems panel
- **WHEN** a TS file contains a template tagged with the configured tag and a bad clause
- **THEN** the Problems panel shows the clause diagnostic with the same message the runtime tag throws, and a clean template shows no diagnostic.

#### Scenario: Member typo is underlined precisely
- **WHEN** `u.nam` accesses an unknown member of a known source element type
- **THEN** the squiggle covers `nam` in that occurrence, rather than the whole query.

#### Scenario: Comparison mismatch has an expression range
- **WHEN** `u.age != 'Finance'` compares a known numeric member to a string literal
- **THEN** the mismatch diagnostic covers that comparison and names both types.

#### Scenario: Syntax fallback remains local
- **WHEN** a structural error identifies an offending clause but has no precise token range
- **THEN** the diagnostic covers that clause instead of the full template.

#### Scenario: Original positions survive transformations
- **WHEN** an error follows interpolations of different lengths, repeated fragments, receiver shorthand, Unicode text, or CRLF line endings
- **THEN** its range identifies the original offending occurrence using document offsets and stays within the template.

### Requirement: Completion scope decided in this change

The system SHALL ship member completion and type hover for single-`from` queries and supported write scopes. Hover SHALL show the inferred row type for a range variable and the property type for a direct member. Completion SHALL offer accessible members after a range-variable dot or partial member name, including incomplete expressions. Diagnostics SHALL retain runtime-compatible messages.

#### Scenario: Scope decision is explicit
- **WHEN** the change is applied
- **THEN** hover and member completion ship for supported scopes instead of being deferred.

#### Scenario: Variable and member hovers
- **WHEN** hovering `u` or `age` in `from u in ${users} where u.age > 18 select u` with `users: User[]`
- **THEN** hover identifies `u: User` or `u.age: number` respectively and highlights the hovered token.

#### Scenario: Incomplete member completion
- **WHEN** requesting completion at `u.` or `u.na` in a supported expression with a known source type
- **THEN** completion offers the source's members with a replacement range limited to the partial member, leaving `u.` and surrounding query text intact.

## ADDED Requirements

### Requirement: Shared supported editor scopes

Hover and member completion SHALL use the same bindings and inferred types as diagnostics for single-source reads, update/delete targets, source-driven write source variables, and insert-source variables. They SHALL respect clause visibility. Unsupported read joins, grouping, continuations, deeper member chains, and unresolved types SHALL produce no invented LQ type information.

#### Scenario: Write target and source members
- **WHEN** requesting member completion or hover for a target or source variable visible in a supported write clause
- **THEN** feedback uses that variable's own target or source element type.

#### Scenario: Unknown type and unsupported scope
- **WHEN** a source cannot be resolved or a read query requires unsupported join/group/continuation scoping
- **THEN** the service adds no LQ hover or member suggestions and continues syntax diagnostics.

### Requirement: Native TypeScript delegation and editor freshness

Editor features SHALL honor the existing tag configuration precedence, use the current unsaved document and TypeScript program, preserve native TypeScript results outside LQ-owned positions and inside interpolations, and never evaluate interpolation expressions. A failed LQ analysis SHALL preserve native results without breaking other templates or requests.

#### Scenario: Native interpolation support
- **WHEN** hover or completion is requested inside `${users.filter(...)}` or outside a recognized template
- **THEN** native TypeScript behavior is preserved without LQ replacements.

#### Scenario: Unsaved changes and custom tag
- **WHEN** the configured tag is `linq` and unsaved edits change a recognized query's variable or source type
- **THEN** hover, completion, and diagnostic ranges reflect those edits, and LQ features ignore default-tag templates.

#### Scenario: Isolated analysis failure
- **WHEN** one template is malformed or its type resolution fails
- **THEN** native service requests and other analyzable templates continue to work without stale LQ information.
