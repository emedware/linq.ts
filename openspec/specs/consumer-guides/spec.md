# consumer-guides Specification

## Purpose

Helps collection users, data-store users and coding agents discover the smallest working path through the library with accurate executable guidance.

## Requirements

### Requirement: Two visible learning paths

The docs homepage SHALL give equally prominent entry links for working with arrays/Sets and querying/updating data stores. Both paths SHALL use one shared operator reference, appear in navigation and search, and present lq as optional syntax. Existing guide URLs SHALL remain reachable.

#### Scenario: Collection-first visitor
- **WHEN** a visitor follows the arrays/Sets entry
- **THEN** the first useful example has complete inputs, synchronous results and required imports without database setup, provider configuration or build-plugin configuration.

#### Scenario: Data-store visitor
- **WHEN** a visitor follows the data-store entry
- **THEN** the guide leads to a runnable SQLite-through-Knex example with setup, query inspection, binding and transaction guidance, explicitly stating provider installation availability.

### Requirement: Practical collection cookbook

The collection cookbook SHALL provide executable recipes for deduplication by key, joining arrays, grouping/aggregation, reconciling records, flattening nested data and deterministic paging. Each recipe SHALL show complete inputs, minimal required imports and expected output, and label mutation. At least deduplication and flattening SHALL include equivalent native JavaScript.

#### Scenario: Copyable recipe
- **WHEN** a consumer copies a cookbook recipe into its documented environment
- **THEN** it typechecks and produces the stated output without missing plugin imports or undeclared input variables.

### Requirement: Collection semantics guidance

The collection path SHALL explain laziness, repeated enumeration, one-shot generators, value versus reference equality, ordering, sync versus async terminals and mutation boundaries. Examples SHALL distinguish ordinary JavaScript collection behavior from library behavior without claiming universal semantic portability to stores.

#### Scenario: Reusing a generator
- **WHEN** a reader follows the one-shot generator example
- **THEN** the guide demonstrates consumption on enumeration and shows how to materialize or recreate a source for repeated use.

### Requirement: Imports and measured bundle guidance

Consumers SHALL have copyable import guidance for base sync queries, optional memory families, async queries and runtime/compiled lq. Bundle claims SHALL identify the measured entry, package version, build conditions and raw/minified/gzip sizes with a reproduction command, distinguishing shipped package dependencies from code retained in an application bundle.

#### Scenario: Small collection application
- **WHEN** a reader follows the base or narrow-plugin import recipe
- **THEN** only needed imports are required, and associated bundle measurements can be reproduced without enabling the full memory umbrella or lq runtime unnecessarily.

### Requirement: Data-store execution boundaries

The data-store path SHALL document translation limits, explicit binding, client-side work, SQL/plan inspection, deferred execution, streaming and transaction scope for supported providers. It SHALL state actual package availability and ORM capabilities without implying entity tracking, relationship loading or other unimplemented features.

#### Scenario: Evaluating a query
- **WHEN** a reader follows a provider query example
- **THEN** they can inspect its execution, identify the documented execution location and transaction scope, and find explicit guidance for unsupported expressions or provider differences.

### Requirement: Packaged consumer skills

The core package SHALL ship discoverable collection-recipes and data-store-queries skills with valid name/description metadata, focused activation guidance and links to canonical examples. Referenced local resources SHALL ship with the skills. Collection guidance SHALL default to sync roots and narrow imports; store guidance SHALL cover binding, inspection and write/transaction boundaries.

#### Scenario: Agent consumes installed skills
- **WHEN** an agent reads either skill from an installed core tarball outside the repository
- **THEN** its referenced local resources resolve and its representative example runs with the documented dependencies and output.

#### Scenario: Optional compiled syntax
- **WHEN** a consumer skill recommends compiled lq
- **THEN** it points to the existing lq-build skill and states the additional package/tool prerequisites instead of requiring compilation for ordinary collection use.

### Requirement: Documentation verification

The project SHALL verify deterministic guide/skill example outputs, required imports, packaged skill resources and internal route links. Rendered examples SHALL share executable source or have drift checks. The homepage-to-first-example journeys SHALL be checked for both paths, and required failures SHALL fail documentation verification.

#### Scenario: Example or link drift
- **WHEN** an example becomes stale, a packaged resource is missing or a learning-path link breaks
- **THEN** documentation verification exits nonzero and identifies the affected example, resource or route.
