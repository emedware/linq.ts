# linq.ts — LQ DSL

Query editor support for [linq.ts](https://github.com/emedware/linq.ts): syntax highlighting, diagnostics, hover, member completion, definition navigation, and spelling fixes inside TypeScript, TSX, and JavaScript tagged templates.

Read the [linq.ts documentation](https://linq-ts.emedware.dev) for [LQ syntax](https://linq-ts.emedware.dev/lq/syntax), query examples, and [editor setup](https://linq-ts.emedware.dev/editors/vscode).

## Get started

Install [**linq.ts — LQ DSL**](https://marketplace.visualstudio.com/items?itemName=emedware.vscode-lq) in VS Code (extension ID `emedware.vscode-lq`). In your project, install the query library:

```sh
npm install @linq.ts/lq
```

```ts
import { lq } from '@linq.ts/lq'

const users = [{ name: 'Ada', age: 36, address: { city: 'London' } }]
const adults = lq`from u in ${users} where u.age >= 18 select u.name`
```

Type `u.` or `u.address.` inside the query to see available members. Hover over a member to inspect its type. Misspelled members and definite literal comparison mismatches receive diagnostics.

Requires VS Code 1.85 or newer and its built-in **TypeScript and JavaScript Language Features** extension. Both VS Code's bundled TypeScript and workspace TypeScript are supported. No separate language server or tsconfig plugin entry is needed for the default tag.

## Supported queries

- Additional sources and `let` bindings.
- Joins, group joins, grouping, and select/group continuations with clause-local visibility.
- Static nested property paths, object projections, and receiver projections.
- Known members of supported write targets and sources.
- Conservative query-variable rename and TypeScript property navigation/rename when identity can be established safely.

## Custom tags

If you import or expose the query function under a different name, set **LQ: Tag Name** in workspace settings:

```json
{
  "lq.tagName": "linq"
}
```

This updates semantic highlighting and TypeScript plugin feedback. An explicit `tagName` in the `lq-editors` entry of `compilerOptions.plugins` takes precedence for plugin feedback. TextMate highlighting covers the default `lq` tag; custom tags use semantic highlighting, which must be enabled in the editor/theme.

## Limits

The extension supports embedded templates, not standalone `.lq` files. Dynamic computed properties, arbitrary calls, and control-flow narrowing are outside its type inference. Unknown types receive conservative feedback; JavaScript benefits from available inferred or JSDoc types. Query result typing in ordinary `tsc` is not supplied by the editor plugin. Browser-based VS Code is not supported by this desktop/remote extension.

## Troubleshooting

After installing or updating, run **Developer: Reload Window**, then **TypeScript: Restart TS Server**. Ensure the built-in TypeScript extension is enabled. For plugin loading details, set `typescript.tsserver.log` to `verbose` and run **TypeScript: Open TS Server Log**; look for `lq-editors`.

[Documentation](https://linq-ts.emedware.dev) · [Report an issue](https://github.com/emedware/linq.ts/issues)

Licensed under MIT.
