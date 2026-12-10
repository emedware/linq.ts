# docs-site

Swelte project — V (native server binary) + Svelte 5 + WebAssembly client modules.

Consumer entry paths: `/collections` (arrays/Sets quickstart, cookbook, semantics,
imports) and `/data-stores` (quickstart, execution) — keep nav (`+route.svelte`),
search (`src/lib/search.ts`), snippets (`src/lib/snippets.ts` + `examples/`), and
`scripts/check-docs.mjs` in sync when adding guide routes.

## Develop

```sh
npm install
npm run dev      # Vite :5174 + V backend :8131, one command
```

## Build & run — two builds, one artifact

`swelte build` typechecks, compiles `dist/server` (single artifact) and
emits the static output into `dist/`. Which machine it targets depends on
the deploy declaration (`package.json:swelte.targetOs/targetArch`,
set by `swelte deploy`):

```sh
npm run build         # deploy target when declared, else this machine
npm run build:local   # always this machine — feeds `swelte preview` below
npm run preview       # serve dist/ + API on one port, no Vite involved
```

Cross-compiling for a deploy target writes a foreign binary that cannot boot
here — verify with artifacts only, then ship (`swelte preview` only runs
host-native output).

`dist/` + `dist/server` are build outputs — never committed (`.gitignore`).

## Build a reusable package

```sh
npm run package       # src/lib -> package/, validates publication metadata
```

Every Swelte project supports both builds. `src/routes` stays application/demo
code and is excluded from the library build. `package/` and application `dist/`
are separate outputs. Export your public API from `src/lib/index.ts`; add
subpath exports and `swelte.v.exports` for public V modules as needed.
`files` includes only library output and V sources. Projects start private;
remove `private: true` when ready to publish. Packaging never publishes to npm.

## Deploy

<!-- swelte:deploy -->

`swelte deploy` writes the platform wrapper for this layout
(`Dockerfile` + ignores, `package.json:swelte.targetOs/targetArch`) and
**replaces this block** with the target's recipe:

```sh
swelte deploy init --target vercel    # Dockerfile.vercel + .vercelignore
swelte deploy init --target docker    # plain Dockerfile
swelte deploy init --target fly       # + fly.toml
swelte deploy init --target railway   # + railway.json
swelte deploy init --target render    # + render.yaml
swelte deploy init --target static    # dist/.swelte-static, no Dockerfile
swelte deploy status                  # drift check (CI)
```

<!-- /swelte:deploy -->

User prose goes below — everything outside the markers is yours.

