<p align="center">
  <img src="https://raw.githubusercontent.com/emedware/linq.ts/master/apps/docs-site/assets/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/lq

[![npm version](https://img.shields.io/npm/v/@linq.ts/lq.svg)](https://www.npmjs.com/package/@linq.ts/lq)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/lq.svg)](https://www.npmjs.com/package/@linq.ts/lq)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

C#-parity query-comprehension DSL as a tagged template. `lq` desugars to the existing
`where` / `select` / `orderBy` / `join` / `groupBy` method calls — no new execution path,
both providers work unchanged. The tag returns one content-independent `LqResult<Output>`
(`Queryable<Output> | WriteOnlyQueryable<Output>`): read templates lower to lazy
ordinary sources, write templates (`update`/`delete`/`insert` heads) to deferred
single-execution write commands — `count()`/`await` share count mode, `toArray()` selects
rows mode, and awaiting an ordinary read query runs nothing (reads are non-thenable).
All other write-source methods reject without executing, and write-only queryables never
feed another query (pass explicit arrays instead). `writeOptions(cmd, …)` configures the
pending command in place; failures are retained per instance, so retry with a new command.

```ts
const users = [{ name: 'Bob', age: 30, deptId: 1 }]
const depts = [{ id: 1, name: 'Engineering' }]
const minAge = 25

// lq is a global (compiled) — no import; sync reads return values, no await
const rows = lq`from u in ${users}
  where u.age > ${minAge}
  orderby u.age descending
  select { name: u.name, age: u.age }
`.toArray()

// joins + grouping
const joined = lq`from u in ${users}
  join d in ${depts} on u.deptId equals d.id
  select { name: u.name, dept: d.name }
`
const deptCounts = lq`from row in ${joined}
  group row by row.dept into g
  select { dept: g.key, n: g.count() }
`.toArray()
```

## Receiver shorthand projections

`select u.{ ... }` copies fields from one entity without repeating the range
variable — shorthand for the ordinary object form with the same provider
behavior and laziness:

```ts
// select u.{ id, name: u.name.toLowerCase() } means:
// select { id: u.id, name: u.name.toLowerCase() }
const slim = lq`from u in ${users}
  select u.{ id, name: u.name.toLowerCase() }
`.toArray()
// same as: select { id: u.id, name: u.name.toLowerCase() }

// Joined fields keep their scope: bare `id` copies `u.id`,
// explicit `department` reads the joined range variable.
const joined = lq`from u in ${users}
  join d in ${depts} on u.deptId equals d.id
  select u.{ id, department: d.name }
`.toArray()
```

Rules:

* The receiver must be a visible range variable (`unknown range variable`
  otherwise, naming clause 2-style call sites as usual).
* Only top-level bare fields expand (`key` → `key: receiver.key`).
  Explicit entries keep their expression scope and can compute or rename.
* Output names must be unique across bare and explicit entries
  (`duplicate output field`), including equivalent quoted spellings
  (`name` vs `'name'`); the diagnostic points at the original select.
* A bare field reads the receiver even when a `let` binding shares its
  name (`select u.{ id }` with `let id = …` projects `u.id`).

## Clauses

```text
from <v> in ${src}                      // first from: exactly one ${...} placeholder
from <v> in <outer>.<member>            // second from only: selectMany over a member
let <name> = <expr>                     // inlined textually into later fragments
where <predicate>                       // repeatable
orderby <key> [ascending|descending] (, …) // one orderby; thenBy not expressible — order before group
join <v> in ${src} on <ok> equals <ik> [into <g>]  // inner / groupJoin
from <v> in <g>.DefaultIfEmpty([dft])   // left join (must follow its join…into)
group <elem> by <key> [into <g>]        // terminal without into needs a select; into continues
select <expr> [into <g>]                // terminal; into continues the query
```

`select … into` / `group … into` / `join … into` continuations rebase the scope onto the
new range variable. One terminal `select` ends the query (no clause may follow it).

## Placeholders

* Sources (`in` / `join … in`) consume a placeholder **structurally** — exactly one
  `${...}` there, which is the collection (or `Queryable`) itself.
* Value placeholders inside expression fragments lower to inline JSON literals
  (number / string / boolean / `null` / `undefined` only): `where u.age > ${min}`.
  Non-primitives there throw explicitly — pass collections via `in ${src}`.
* The runtime tag interleaves `strings` with NUL markers (`\0{i}\0`) so each value keeps
  its index; sources splice verbatim (re-evaluated per call — keep them pure value refs).

## What lives where

| File | What it does |
|---|---|
| `src/index.ts` | `lq` tag (`.` entry, runtime-neutral — never imports node-only code), `validateLqTemplate`, `interleave`, `LqResult<Output>` (`Queryable \| WriteOnlyQueryable`, one content-independent signature), `LqTag` (the tag signature, for ambient-global declarations), `constructLqWrite` (shared deferred write constructor used by the runtime tag and unanalyzable-fallback paths), `writeOptions`. |
| `src/parser.ts` | Shared lexer: clause splitter, `ParsedClause` / `ParsedQuery`, `LqSyntaxError(clauseIndex, clauseKind, fragment, message)`. Placeholder-aware (`\0{i}\0` markers); string/template literals masked so scanning never splits inside them. Write heads: `update <v> in ${target}`, `delete <v> in ${target}`, `insert in ${target} [from <v> in ${source}]` (source-`from` merged via `mergeInsertSourceFrom`). |
| `src/emit.ts` | `./emit` parser-free emit helpers (runtime-neutral — no `acorn`/parser/desugar imports): `assertLqWriteTarget` / `assertLqReadableSource` / `readLqEmitSource` / `readLqEmitMergeSource` guards + `constructLqEmitWrite` lazy write command. Compiled output imports only this + `@linq.ts/core`. |
| `src/desugar.ts` | Validation + execution: `desugar(body, values)` → `DesugarPlan.run()`, structural `analyzeStructure` (provider/value-free, reads) + `analyzeWriteStructure` (provider-free, writes), `emitMethodCalls` (method-chain emission) + `emitWriteCall` (parser-free direct-verb write emission via `./emit`). Errors are `lq: clause N (kind) …: \`fragment\``. |
| `src/plugin.ts` | `./plugin` build plugin (node-only): `findLqTemplates`, `validateSource` / `validateSourceWithRanges` (fail builds with runtime-identical diagnostics, reads + writes), `compileBody` / `compileSource` (emit `from(…).where(…).select(…)` for every language-valid read, direct-verb `@linq.ts/lq/emit` calls for every language-valid write; language-invalid templates fail the build), `lqPlugin({ mode: 'validate-only' \| 'compile', tag })`. |
| `src/grammar-def.ts` | Single source of truth: `GRAMMAR_DEF` (clauses / contextual / directions / expressions), `LQ_VERSION`. Add a keyword here, regenerate artifacts. |
| `src/grammars.ts` | `./grammars` pure builders: `expressionRules()` (ordered tokenizer: strings → placeholders → calls → keywords → members → constants → numbers → operators → punctuation), `getTextMateGrammar()` / `getMonarchDef()` / `getTreeSitterRules()`. |
| `src/keywords.ts` | Granular keyword re-exports (`CLAUSE_KEYWORDS`, `JOIN_SUB_KEYWORDS`, `GROUP_SUB_KEYWORDS`, `ORDER_DIRECTIONS`, `INTO_KEYWORD`, `DEFAULT_IF_EMPTY`). |

Expression language: the `linq` JS-compatible fragment surface (`acorn` `ecmaVersion: 2020`):
comparison / arithmetic / logical / nullish / ternary / unary, string ops
(`startsWith/endsWith/contains/substring/indexOf/length/trim/concat/replace/toUpperCase/toLowerCase/like/isEmpty/isNullOrEmpty/isNull/isNotNull`),
group aggregates (`entries.count/sum/avg/min/max`, incl. `entries.where(…).<agg>` filters),
`Math.floor/ceil/round/abs`. Free identifiers that aren't range vars / `let`s / globals
fail explicitly (`unknown range variable …`) — only lambda-parameter properties compile.

## Unsupported (explicit fail, not silent SQL)

Subqueries (`from … select` inside an expression — materialize with `toArray()` first),
chained joins before a pending `join…select`, `let` before a second `from`,
`from`/`join`/`orderby` after non-terminal `join` / `group … into`,
`orderby` after `group`, member-path join sources (use second-`from`), non-placeholder
join sources, group-key references other than `g.key` (those need `HAVING`).

Every other accepted shape compiles: member-`from` chains with live outer
variables (transparent `__pair` carrier), scalar/object `select … into` joins,
and left joins after continuations all lower with runtime-identical rows on
memory (async + sync). Provider limits stay execution-time errors: member-`from`
on Knex and scalar-`into` keys on SQLite reject explicitly instead of
materializing. `join` after `group … into` and `orderby` after `… into` stay
language errors in both modes.

## Editors

Highlighting + diagnostics come from the same `grammar-def.ts` + parser: see
[`apps/editors`](../../apps/editors/README.md) (`emedware.vscode-lq`, TextMate + semantic tokens
+ TS Server diagnostics via `validateSourceWithRanges`).

### Editor range contract (`validateSourceWithRanges`)

Ranges are additive metadata — diagnostic messages are unchanged:

- token/expression range when the error names the offending token
  (e.g. `u.nam` covers exactly `nam` in that occurrence);
- otherwise the offending clause's fragment range;
- template bounds only when no clause can be located.

Offsets are UTF-16 code units (TypeScript/JavaScript string indexing).
`parseLqBody` records additive `span`/`fragmentStart`/`fragmentEnd` per
clause on marked (NUL-sentinel) bodies; `mapMarkedToSource` maps
marked-body offsets back to original `${...}` source positions
(variable-length interpolations, repeated fragments, CRLF, and Unicode).
Receiver shorthand reports against the original `u.{ ... }` token
(`locateReceiverField`); source-driven write-head `on`/`equals` keys trace
to the original head fragment (`writeHeadKeyProvenance`).

## Build skill

Agent-consumable doc for wiring the plugin, declaring `lq` as a global, and
the fake-sync pattern over `@linq.ts/core/sync`: see
[`skills/build/SKILL.md`](./skills/build/SKILL.md) (ships with this package).
