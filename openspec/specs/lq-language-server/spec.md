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

The system SHALL resolve source element types and check members against bindings visible at each expression position across reads and writes. Unknown members of known types SHALL receive runtime-compatible diagnostics. Value-position placeholders SHALL remain opaque and SHALL NOT be evaluated. An unresolved binding SHALL NOT suppress checks for other known bindings.

#### Scenario: Unknown member diagnosed with inferred type

- **WHEN** editing `` lq`from u in ${users} where u.nam != 'x' select u` `` with `users: User[]`
- **THEN** the editor reports the same unknown-identifier message the runtime tag throws for `u.nam`.

### Requirement: Comparison operand-type checking for single-from queries

The system SHALL compare known member types against literal comparison operands across supported scopes and nested property paths, reporting definite mismatches naming both types. It SHALL skip opaque value placeholders and comparisons whose unknown or union types do not establish a definite mismatch.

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

### Requirement: Query definition navigation

Definition navigation SHALL resolve a bound query variable to its query declaration and a supported direct member to its TypeScript property declarations, using original source ranges. It SHALL use the clause-local scope graph shared with hover and completion, so reused names across continuation boundaries resolve to the continuation declaration nearest-before the use. It SHALL return no invented declaration for an unresolved or unsupported target.

#### Scenario: Variable definition
- **WHEN** navigating from `u` in `where u.age > 18` in a supported query
- **THEN** the destination is the declaration of that binding in the query head.

#### Scenario: Property definition across files
- **WHEN** navigating from `age` in `u.age` whose row type imports `User` from another project file
- **THEN** the destination identifies the corresponding property declaration in that file.

### Requirement: Diagnostic spelling quick fixes

The editor SHALL offer individually selectable spelling corrections for unknown direct members of known types and unknown variables with visible query bindings when close candidates exist. Each action SHALL identify its replacement and edit only the diagnosed reference, preserving query syntax and unrelated output names. It SHALL provide no speculative type-conversion, structural-repair, or fix-all action.

#### Scenario: Member correction
- **WHEN** `u.nmae` is diagnosed and the source has a close matching `name` member
- **THEN** a correction to `name` is offered, and applying it changes only that reference.

#### Scenario: Multiple or absent candidates
- **WHEN** several close members exist, or none exists
- **THEN** separate labeled alternatives are offered for the close candidates, or no spelling action is offered respectively.

#### Scenario: Variable correction respects visibility
- **WHEN** `usr.age` is diagnosed and `user` is a close visible binding
- **THEN** a correction to `user.age` is offered without suggesting out-of-scope bindings.

### Requirement: Query-local binding rename

Rename from a supported query variable declaration or reference SHALL return the declaration and all references bound to it within the template. Reused names across continuation boundaries SHALL resolve through clause-local binding identity: only the declaration active at the cursor and its bound uses are included. It SHALL preserve unrelated variables, TypeScript interpolation identifiers, literal text, comments, and output field names, expanding shorthand when needed. Unsupported or ambiguous bindings SHALL be declined with an explanation.

#### Scenario: Rename one local binding
- **WHEN** renaming `u` in a supported template beside another template also declaring `u`
- **THEN** only the selected binding's declaration and bound uses are included.

#### Scenario: Continuation rename isolation
- **WHEN** renaming a reused binding name across a `select ... into` continuation boundary (for example the final `u` in `from u in ${users} select u into u select u`)
- **THEN** the edit covers only the continuation declaration and its bound uses, never the earlier binding.

#### Scenario: Projection shorthand retains its output name
- **WHEN** renaming a variable used in a projection shorthand that also supplies an output key
- **THEN** the edit expands the shorthand as needed so the output key remains unchanged.

### Requirement: Bidirectional TypeScript property rename

Property rename initiated from a TypeScript declaration/reference or supported LQ property reference SHALL include native TypeScript rename locations and symbol-matched LQ references across files in the current TypeScript project. Supported LQ references include direct members, receiver shorthand, and statically bound write target field keys. Same-spelled properties with different declaration identities SHALL be excluded.

#### Scenario: Rename from TypeScript
- **WHEN** renaming `User.age` from its declaration with native uses and supported queries in multiple project files
- **THEN** the preview includes the declaration, native uses, and matching query property references, including unsaved edits.

#### Scenario: Rename from LQ
- **WHEN** renaming `age` from `u.age` in a supported query
- **THEN** the preview contains the same symbol's native and LQ rename locations as initiation from its TypeScript declaration.

#### Scenario: Preserve aliases and unrelated properties
- **WHEN** renaming `User.name` to `displayName` with read projection `select { label: u.name }` and an unrelated `Company.name`
- **THEN** the member reference changes, while `label` and `Company.name` remain unchanged; receiver projection shorthand is expanded if needed to preserve its existing output key.

#### Scenario: Write target field keys follow the property
- **WHEN** renaming a property used as a statically resolved patch or insertion target field in a supported write
- **THEN** the target field key and matching member references change, while unrelated read output aliases remain unchanged.

### Requirement: Conservative refactoring boundaries

Navigation and edit actions SHALL honor configured tags, current snapshots, scope visibility, and original UTF-16 document ranges. They SHALL preserve native TypeScript behavior inside interpolations and outside LQ-owned positions. No analysis SHALL execute interpolations or apply edits automatically. Unsupported or ambiguous LQ targets SHALL not produce guessed edits; property rename SHALL decline if matching candidates cannot be classified safely.

#### Scenario: Unresolved or ambiguous property
- **WHEN** property rename cannot identify a unique declaration family or safely classify a potentially matching LQ reference in the project
- **THEN** rename is declined with a reason rather than presenting a partial or name-based project edit.

#### Scenario: Native actions and fresh edits
- **WHEN** requesting an action inside an interpolation or native code after unsaved document changes
- **THEN** native results are preserved, with symbol-matched LQ rename locations added when applicable and ranges reflecting current snapshots.

#### Scenario: Original source edits
- **WHEN** a correction or rename follows variable-length interpolations, repeated fragments, CRLF, or Unicode text
- **THEN** previewed edits affect the correct original occurrences without overlapping or changing unrelated text.

### Requirement: Reusable unchanged editor analysis

Repeated diagnostics, hover, and completion requests for an unchanged document, resolved tag, and semantic environment SHALL reuse completed LQ analysis. Warm requests SHALL avoid repeating template discovery, clause parsing, and already-resolved source member enumeration. Native TypeScript requests SHALL retain their existing delegation behavior.

#### Scenario: Warm mixed requests
- **WHEN** diagnostics, hover, and completion are repeated for the same query without document, tag, or semantic changes
- **THEN** results remain equivalent to cold results and instrumentation records no repeat template discovery, clause parsing, or enumeration of already-resolved source members after warm-up.

#### Scenario: No query file
- **WHEN** repeated requests target an unchanged file without configured-tag templates
- **THEN** the service reuses the absence of LQ templates and performs no LQ type resolution or project-wide query indexing.

### Requirement: Dependency-aware analysis freshness

Reusable results SHALL reflect current unsaved text, resolved tag configuration, and the host's semantic environment. Changes to imported types SHALL invalidate dependent semantic results even when query text is unchanged. Projects SHALL NOT share cached symbols or results, and reuse SHALL be disabled where freshness cannot be established.

#### Scenario: Imported type edit
- **WHEN** an imported row type changes while its query file is unchanged
- **THEN** the next request reflects the new members, types, and property identities without stale diagnostics or suggestions.

#### Scenario: Unsaved text and tag change
- **WHEN** unsaved edits move a query or the resolved tag configuration changes
- **THEN** the next request uses current templates and original ranges and does not return cached results for the old text or tag.

#### Scenario: Project isolation
- **WHEN** two projects contain the same path and query text but different source types
- **THEN** each request uses its own project's types and declaration identities.

#### Scenario: Unknown semantic generation
- **WHEN** a host cannot establish a stable semantic environment identity
- **THEN** semantic analysis is recomputed safely while independently valid syntax reuse remains available.

### Requirement: Bounded reusable state

The service SHALL bound retained analysis by entry count and retained source size, release semantic references when replacing their generation, and avoid permanent caching of interrupted or failed computations. Eviction SHALL affect performance only, never correctness. No polling or background work SHALL be required to keep caches valid.

#### Scenario: Many versions and files
- **WHEN** requests exceed the configured internal cache capacity across files and document versions
- **THEN** retained state remains within documented limits and evicted files can be analyzed again with equivalent results.

#### Scenario: Interrupted or failed analysis
- **WHEN** analysis is interrupted or type resolution throws and a later request succeeds
- **THEN** the later request retries incomplete work and cannot reuse a poisoned or partial result.

### Requirement: Non-executing editor validation

Editor validation SHALL analyze query syntax and expressions without constructing or executing runtime query plans or evaluating user code. It SHALL preserve the existing validator's acceptance and runtime-compatible diagnostic text for statically checkable cases, including unsupported compilation shapes, and preserve original diagnostic range behavior.

#### Scenario: Validation parity
- **WHEN** the editor validates the read/write acceptance and diagnostic corpus, including valid queries not supported by compilation
- **THEN** acceptance, diagnostic messages, and original ranges match the established behavior without query-plan construction or execution.

#### Scenario: Side-effecting source expression
- **WHEN** a template contains interpolation expressions with observable side effects
- **THEN** validation reports syntax/type feedback without evaluating those expressions or invoking query execution.

### Requirement: Reproducible language-service performance evidence

The project SHALL provide repeatable cold/warm diagnostic, hover, and completion workloads with native TypeScript baseline and LQ overhead reported separately. Regression checks SHALL enforce operation-count budgets for unchanged requests and AST lookup, while timing reports SHALL state workload, environment, and cache state without machine-independent latency claims.

#### Scenario: AST lookup traversal budget
- **WHEN** interpolation-node lookup runs against an instrumented nested TypeScript AST
- **THEN** it does not recursively traverse the same subtree through overlapping child APIs and node visits remain bounded by the AST size for one lookup.

#### Scenario: Performance report
- **WHEN** the benchmark runs on no-query, multi-query, deeply nested expression, and wide-source-type fixtures
- **THEN** it reports cold/warm request latency, LQ operation counts, native baseline, cache behavior, and before/after results under the same environment.

#### Scenario: Interactive requests stay local
- **WHEN** ordinary diagnostics, hover, or completion run in a multi-file project
- **THEN** they do not build a whole-project query rename index; explicit rename retains its existing safety checks.
