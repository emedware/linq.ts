# Design

## Context

See proposal.md for motivation and specs/lq-source-driven-writes/spec.md for
requirements. Today `packages/lq/src/parser.ts` lexes `update`/`delete`/`insert`
heads plus an insert-only source continuation (`mergeInsertSourceFrom` merges
`insert …` + following `from s in ${src}` into one head; `splitInsertHeadFragment`
splits target vs source). `desugar.ts` validates the head (`validateWriteHead`),
the tail (`validateWriteClauses`: repeated `where` + terminal object `select`,
`delete` takes no `select`), then lowers: single-target `update`/`delete` build a
match/patch command against the bound target; constant `insert` evaluates one
object; source-driven `insert` reads+projects the readable source once
(`readLqInsertSource`) then dispatches one `insert`. Construction captures
placeholder values once and performs no reads/writes; `constructLqWrite` is the
shared deferred constructor reused by compiled emission (`emitWriteCall`), and
`plugin.ts` validates with stub target/source bindings. The CUD engine already
offers the lowering target: `mergeFrom(source, match, { whenMatched,
whenNotMatched })` (mem/idb/knex, per `cud-merge` spec). Editor scope
(`apps/editors/src/typecheck.ts` `analyzeWriteTemplate`) currently binds the
update/delete target var OR the insert-source var — never both.

## Goals / Non-Goals

**Goals:** accept `update u in ${target} from s in ${source} on <tk> equals
<sk> [where …] select { patch }` and the `delete` counterpart; lower update
through the existing `mergeFrom` command (`whenMatched` computes the patch,
no `whenNotMatched`) and delete through the new `deleteFrom` command (see
`add-delete-from-cud`); preserve
single-evaluation, fail-before-mutate, `writeOptions`, and result-mode
semantics; keep runtime/plugin/editor/grammar parity.

**Non-Goals:** no `mergeFrom` semantics change (delete gets its own additive
`deleteFrom` command in `add-delete-from-cud`, which this change depends on); no upsert/merge DSL, no multi-key/composite join syntax
beyond one `on`/`equals` pair, no SQL pushdown beyond what `mergeFrom`
providers already do; no versioned-CUD or EFL interaction change; no read-path
grammar change.

## Decisions

### Head continuation generalizes from insert to update/delete

Generalize `mergeInsertSourceFrom` into a shared head-continuation merge:
after an `update`/`delete` head, a following `from <var> in <src>` clause is
consumed as the source continuation (not a read source), exactly like the
insert path. Then split the merged head into target placeholder, source
variable + source placeholder, and the `on <target-key> equals <source-key>`
tail. Reuse the `splitJoinFragment`-style top-level `on`/`equals` scan
(depth/mask aware, `splitTopLevelEquals`) so member/placeholder text cannot
fake a key boundary. Alternatives considered: a new `join`-clause form inside
writes — rejected, because the spec fixes the join to the head (`on`/`equals`
on the head line) and write tails stay `where`-only. Scope diagnostics reuse
the clause-index shape: unknown range var in either key fails construction
naming the variable and the visible pair.

### Analysis shape carries both range vars plus the key pair

Extend `LqWriteAnalysis` / `WritePlanSpec` with `sourceVar: string | null`,
`targetKey: string`, `sourceKey: string` (fragments keep NUL markers intact).
`parseWriteTemplate` / `analyzeWriteStructure` populate them provider-free;
`validateWriteTemplate` checks identifiers in `where`/`select`/keys against
the two-var scope plus value-placeholder inlining, and rejects other join
shapes (`join`, `group`, `orderby`, second `from`) with the existing
clause-index errors. Both range vars stay in scope for `where` and for the
update patch (mirrors `mergeFrom`'s `(target, source)` callback pair); the
patch MUST read at least the source side but may also read target fields
(e.g. `select { total: u.total + s.delta }`).

### Lowering: update via mergeFrom, delete via deleteFrom

- **Update:** at execution, after binding/target preflight (below), build the
  pair predicate (AND of `where` fragments over `(u, s)`), the `match`
  `(t, s) => keyEq(t, s)` from the `on`/`equals` key lambdas, and
  `whenMatched: (t, s) => patch(t, s)` from the terminal object `select`;
  dispatch one `mergeFrom(sourceQuery, match, { whenMatched })` with no
  `whenNotMatched` (unmatched source rows ignored, unmatched targets
  untouched). The `sourceQuery` is the readable source value presented as a
  one-shot query (same readability gate as `readLqInsertSource`:
  `assertReadableSource` + `toArray`/iterable materialization); providers
  without `mergeFrom` support reject explicitly as today.
- **Delete:** build the same pair predicate and key match, fold the pair
  `where` into the join match, and dispatch one
  `deleteFrom(sourceQuery, match)` (see `add-delete-from-cud`) — one command
  per execution on every provider (mem: plan hit-set atomically; knex:
  `DELETE WHERE EXISTS`; idb: single store tx). A terminal `select` on delete
  rejects like the single-target form.
- Single-target `update`/`delete` paths keep exact current semantics;
  source-driven update adds no new provider surface; source-driven delete
  depends on the additive `deleteFrom` command (no `mergeFrom` change).

### Single evaluation from construction through execution

`constructLqWrite` gains the new fields (`sourceVar`, `targetKey`,
`sourceKey`); callers still evaluate target/source/placeholder expressions
once at construction and fragment lambdas stay deferred. `emitWriteCall`
collects the new referenced placeholders the same way (target + source +
value placeholders in `where`/`select`/keys) so compiled and runtime
construction evaluate each expression once with identical guards. Unsupported
emission shapes keep the runtime-tag fallback; nothing evaluates or mutates
at compile/construction time.

### Preflight, atomicity, options, result modes

Order per execution: (1) target write-only/binding check + `supportsReturning`
preflight for `toArray`; (2) source readability check; (3) single source read
+ projection/match planning — any failure before dispatch leaves the target
untouched; (4) one command dispatch. `count` reports affected rows;
`toArray` reports post-images (update) / pre-images (delete) where the
provider supports returning, else rejects before mutation. `writeOptions`
(`expected`, `allowFullTable`, `extra`) forwards unchanged; a predicate-free
source-driven `update`/`delete` (no `where`) still requires explicit
`allowFullTable` — the bare join never implies it. Empty-match (`{}`) keeps
existing full-table guard behavior.

### Tooling and docs parity

- **Plugin** (`plugin.ts`): `validateWriteBody` stubs both target (fake
  binding) and source (`[]`) so the same structural/expression diagnostics
  run build-time; `compileBody` gates on `analyzeWriteStructure` including
  the new keys, falling back to runtime on failure.
- **Editors/LS** (`apps/editors/src/typecheck.ts`, `extension.ts`): bind two
  scope vars (`target` + `source` roles with their placeholder indexes),
  check `where`/`select`/key fragments against the pair, surface join-key
  scope errors verbatim; no conditional return-type inference.
- **Grammars** (`grammar-def.ts` + emit script): no new keywords needed
  (`from`/`on`/`equals` are already contextual/clause); update CUD fixtures
  so `from`/`on`/`equals` continuations on `update`/`delete` heads lex as
  head continuations while member/object-key spellings keep expression
  roles; regenerate + `pnpm check:grammars`.
- **Docs-site** (`/lq/writes` + snippets): extend the table-to-table story —
  update-from-selection and delete-from-selection examples with
  one-source-read/one-command guarantees and the `allowFullTable` note.

## Risks / Trade-offs

- [Risk] Source materialization costs memory (same as source-driven insert) → Mitigation: document one-read-then-command, no streaming pushdown claim; providers may compile when compatible but must reject untranslatable sources before writing.
- [Risk] `mergeFrom`/`deleteFrom`-less providers reject source-driven writes at execution → Mitigation: explicit capability error before mutation, covered by cross-provider tests.
- [Risk] Pair-scope `where`/patch lambdas must parse in the expression compiler over two params → Mitigation: reuse `parsePredicate`/`parseObject` entry points with two-arg lambdas; scope errors stay clause-indexed.
- [Risk] Delete-via-`deleteFrom` needs the sibling change first → Mitigation: `add-delete-from-cud` lands the contract + all three providers before lq lowering; lq tasks depend on it explicitly.
- [Risk] Grammar `from` on write heads vs read `from` confusion → Mitigation: head-continuation merge is position-gated (only the clause immediately after an `update`/`delete` head); all other `from`s keep read/unsupported diagnostics.

## Migration Plan

Additive, no data migration. Land parser + desugar + constructor + plugin +
editor/grammar + docs together behind the new head shape; existing templates
parse/lower byte-identically. Rollback: revert the change; no stored state.
