# Design

## Context

See proposal.md for motivation. The home page describes a LINQ-based ORM and links to a combined quickstart. Navigation lives in +route.svelte; search maintains a separate static index. Snippets are authored in src/lib/snippets.ts and highlighted into snippets.gen.ts at build time. Core has sync/sync-read entries and narrow side-effect plugins. The core README mixes consumer guidance with internal file inventories and contains older direct-write entry descriptions.

The existing lq-build skill ships from packages/lq/skills through an explicit files list. Core has no consumer skills or files allow-list today. Knex and IDB remain private; the publish fence permits core and lq only. Existing docs installation snippets nevertheless recommend npm-installing private providers. No current docs-site capability exists in the spec inventory, although an archived delta describes the original shell.

## Goals / Non-Goals

**Goals:** Make each audience's first useful task self-contained; share canonical operator semantics and tested snippets; make consumer skills useful from installed artifacts.
**Non-Goals:** Two separate websites, duplicated API references, new APIs/providers/ORM machinery, provider publication, a docs framework migration or deployment.

## Decisions

### One site with two starts

Use the positioning “Composable queries over collections and data stores.” Put two equal primary cards on the home page: “Work with arrays and sets” at /collections and “Query and update data stores” at /data-stores. Add /collections/quickstart, /collections/cookbook, /collections/semantics and /collections/imports; add /data-stores/quickstart and /data-stores/execution. Keep /core/* as shared operator references and retain /install and /quickstart as useful hubs linking both paths. Preserve existing provider/lq/editor URLs.

Separate websites were rejected because they would duplicate reference content and drift. Do not require a persistent audience selector; plain links, grouped navigation and matching search entries preserve direct linking and SSR simplicity.

### A synchronous first success

The collection quickstart uses core/sync with a literal input and a simple filter/project terminal returning an array immediately. It needs no optional plugin, async keyword, lq package, store setup or tooling. Follow with individually scoped ordering, set, group, join and sequence recipes, each importing only its required feature modules. Introduce core/sync-read as a read-only root option in the import guide; reserve writable roots and reconciliation for explicitly labeled mutation recipes.

Show actual equality and laziness behavior, including repeated enumeration of arrays versus consumed generators, output ordering, and detached write results where applicable. Native deduplication examples use matching key semantics; do not imply native Set object identity equals library value equality. At least deduplication and flattening have native equivalents. Direct links explain optional runtime lq and compiled sync lq later.

### Data stores with honest availability

Use Knex/SQLite for the initial local walkthrough with explicit prerequisites, quoted-value binding, inspection before execution, a report and commit/rollback. Explain translation versus client work per provider and avoid “write once anywhere” claims. Spell out the library's query/write abstraction and current lack of entity tracking or automatic relationship loading.

While providers remain private, offer repository/local-tarball setup and clearly label it; remove unconditional public npm-install instructions for private packages. Link the planned SQLite CLI and IDB dogfood only after they exist. This change can stand alone with its own executable walkthrough; if the parity example is already present, reuse its source instead of duplicating it.

### Executable source and measurements

Add a small set of typed consumer example modules with fixed inputs and exported expected outputs. Feed snippets.ts through source extraction or exact drift checks so highlighted pages do not become a second source of code. Use existing Mocha/tsx for output assertions and isolated processes for plugin-specific examples, preventing full-suite side effects from hiding missing imports. A focused check:docs command verifies examples, routes, search links and generated snippet consistency.

Reuse lq-sync production bundle reporting for compiled cases and add comparable fluent base/narrow-entry measurements where absent. Publish version, bundler/minifier versions and flags, entry imports, raw/minified/gzip output and reproduction command. Distinguish application bundle size from installed acorn/package size. Avoid unmeasured “zero-cost” or “smallest” claims.

### Two packaged skills in core

Create packages/core/skills/collection-recipes/SKILL.md and packages/core/skills/data-store-queries/SKILL.md. Core is the shared dependency, so both workflows are discoverable without installing optional lq or a private provider. Skills contain concise triggers, decision steps, narrow-import recipes, verification steps and provider prerequisites; detailed examples live in packaged references shared or checked against the executable examples.

Use relative paths only for resources shipped in the same package; use documented package-qualified discovery for lq's existing skills/build/SKILL.md and canonical URLs for web docs. Include enough local guidance that the first example does not need repository-only files or network access. Do not claim automatic skill installation by every agent host; document manual discovery and the project's supported extraction path.

Add an explicit core files list preserving dist, README, license and skill resources. Verify the packed contents rather than assuming a source tree folder will ship. Existing lq-build behavior is retained; no new general-purpose skill generator is built.

### Verification and neighboring changes

Add lightweight navigation/search/link checks and a browser smoke of homepage → first complete example for both paths, including narrow/mobile viewport review and keyboard access. Use existing browser tooling if the IDB change has landed; otherwise a docs-local browser check can be added without making documentation depend on private fixture internals.

The packed-consumer change is the recommended prerequisite for final tarball verification. Register skills/resource and representative example assertions there when available; otherwise provide a standalone clean-tarball check that can later be called by it. Newly required checks must fail clearly, never skip based solely on a missing file. Update release verification once integrated, without modifying earlier planning artifacts in this change.

## Risks / Trade-offs

- [Docs drift across pages, skills and READMEs] → Shared executable inputs or exact extraction/drift assertions and packaged-resource checks.
- [Narrow imports pass only due to earlier tests] → Process-isolated recipe execution with explicit imports.
- [Private providers confuse visitors] → Clear availability labels and local setup; no publication changes.
- [New packaging allow-list omits assets] → Compare fresh tarball exports/resources/license against existing required contents.
- [Bundle numbers change rapidly] → Generated reports with versions and reproducible commands, not manually copied marketing totals.
- [Scope grows into a full docs rewrite] → Add focused entry guides and fix touched/stale claims; preserve shared reference URLs.

## Migration Plan

Land executable examples with their docs, then navigation, skills and packaged checks. Regenerate highlighting and search entries, run documentation and consumer checks, and inspect both browser journeys. Existing URLs remain functional throughout. Rollback restores home/navigation and removes added guides/skills/check registrations; no runtime or user-data migration is required.

