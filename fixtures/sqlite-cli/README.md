# sqlite-cli fixture (query-execution parity)

Credential-free local SQLite consumer: packed `@linq.ts/core` + `@linq.ts/lq`
from vendor tarballs, fixture-private Knex/SQLite wired to the packed
providers. No service credentials, no workspace aliases. Knex stays private
(not packed, not published).

## Commands

```sh
# from the repo root: rebuild + repack, reinstall, run the report
sh fixtures/sqlite-cli/refresh.sh

# run the report against the current install (after refresh)
npm --prefix fixtures/sqlite-cli run report
```

## What it proves

- Deterministic report: `age >= 28` projection returns Alice, the quoted
  `O'Brien; DROP TABLE users;--` row and Cara; the quoted value travels as a
  `?` binding, never SQL text.
- Join report: select-into users joined to departments returns the fixed
  three-row report in one statement.
- Transactional writes: commit persists id 9; a sentinel rollback restores
  ids `[1, 2, 3, 4, 9]`.
- Any unexpected report/commit/rollback outcome exits nonzero.
