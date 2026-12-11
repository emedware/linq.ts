# Spec Delta

## ADDED Requirements

### Requirement: Query definition navigation

Definition navigation SHALL resolve a bound query variable to its query declaration and a supported direct member to its TypeScript property declarations, using original source ranges. It SHALL use the supported single-source read and write scopes shared with hover and completion, and return no invented declaration for an unresolved or unsupported target.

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

Rename from a supported query variable declaration or reference SHALL return the declaration and all references bound to it within the template. It SHALL preserve unrelated variables, TypeScript interpolation identifiers, literal text, comments, and output field names, expanding shorthand when needed. Unsupported or ambiguous bindings SHALL be declined with an explanation.

#### Scenario: Rename one local binding
- **WHEN** renaming `u` in a supported template beside another template also declaring `u`
- **THEN** only the selected binding's declaration and bound uses are included.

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
