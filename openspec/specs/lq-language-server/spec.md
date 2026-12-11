# lq-language-server Specification

## Purpose

The `lq-ls` language server restores types and completion inside `lq` template
strings by inferring source element types and propagating range-variable types.

## Requirements

### Requirement: Type inference and completion for single-from queries

The system SHALL locate `` lq`…` `` templates, infer the element type of `in ${src}` from the TypeScript program, propagate the range-variable type through `where`/`orderby`/`select` fragments, and emit semantic tokens for expression positions (literals, variables, properties, operators, calls) derived from the same `grammar-def.ts` expression vocabulary as the static TextMate grammar.

#### Scenario: Typo completed and diagnosed

- **WHEN** editing `` lq`from u in ${users} where u.█ select u` `` with `users: User[]`
- **THEN** completion offers `User` members and `u.nam` reports the same unknown identifier message the runtime tag throws.

#### Scenario: Typo diagnosed with inferred types

- **WHEN** editing `` lq`from u in ${users} where u.█ select u` `` with `users: User[]`
- **THEN** `u.nam` reports the same unknown identifier message the runtime tag throws.

#### Scenario: Expression tokens emitted

- **WHEN** a document contains `` lq`from g in ${rows} where g.key != 'Finance' select { dept: g.key, n: g.count() }` ``
- **THEN** the semantic-tokens provider emits variable/property/operator/string/call tokens for the expression spans (not just clause keywords and `${...}` placeholders).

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

### Requirement: Plugin honours configured tag

The system SHALL resolve the tag name in the plugin as `tsconfig` plugin entry first, then VSCode `lq.tagName` forwarded via `onConfigurationChanged`, defaulting to `"lq"`, and scan only templates using that tag.

#### Scenario: Custom tag diagnosed, default tag ignored
- **WHEN** the tag is configured to `linq` and a file mixes `linq` and `lq` templates with the same typo
- **THEN** only the `linq` template reports the diagnostic.

### Requirement: Placeholder-aware member checking for single-from queries

The system SHALL resolve each `${src}` in `in` position through the TypeScript program to its element type, bind the range variable to that element type inside `where`/`orderby`/`select` fragments, and report unknown member access reusing the runtime error strings verbatim. Placeholders in value position are opaque spans — never checked, never interpolated. Scope is single-`from` only; group aliases and multi-source/join scoping are out of scope.

#### Scenario: Unknown member diagnosed with inferred type

- **WHEN** editing `` lq`from u in ${users} where u.nam != 'x' select u` `` with `users: User[]`
- **THEN** the editor reports the same unknown-identifier message the runtime tag throws for `u.nam`.

### Requirement: Comparison operand-type checking for single-from queries

The system SHALL compare the TypeScript type of the member side against the literal side of comparison operators and report a mismatch diagnostic naming both types; value-position placeholders are always skipped.

#### Scenario: Mismatched comparison diagnosed

- **WHEN** editing `` lq`from u in ${users} where u.age != 'Finance' select u` `` with `age: number`
- **THEN** the editor reports a type-mismatch diagnostic naming `number` vs `string`, while `where u.age != ${threshold}` reports nothing (placeholder is opaque).

### Requirement: CUD scope and field feedback

Editor tooling SHALL recognize CUD range variables and insert-source variables, infer available entry members from target/source expressions, and validate selected patch/insert fields where type information is available. Syntax diagnostics SHALL match shared runtime clause-index messages. Tooling SHALL retain one common tag return signature and SHALL NOT claim conditional TypeScript return inference from template text.

#### Scenario: Computed patch completion
- **WHEN** editing `update u in ${users} select { age: u. }` with typed users
- **THEN** completion offers user members and invalid selected fields are diagnosed when their target type is known.

#### Scenario: Invalid write structure
- **WHEN** a delete includes a select clause or an update lacks its terminal object selection
- **THEN** editor and runtime validation report the same structural diagnostic at the offending clause.

#### Scenario: Dynamic operation source
- **WHEN** a source expression's read/write kind cannot be statically established
- **THEN** tooling preserves the common API and runtime source validation remains authoritative.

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
