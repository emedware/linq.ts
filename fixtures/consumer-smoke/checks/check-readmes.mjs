// Execute the actual introductory Markdown snippets against fixture-local packages.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import { lqPlugin } from '@linq.ts/lq/plugin'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dir = mkdtempSync(join(root, 'tmp-compiled-readmes-'))
const cases = [
  ['../../README.md', 0, "assert.deepEqual(names, ['Bob', 'David'])"],
  ['../../README.md', 1, ''],
  ['../../README.md', 2, "assert.deepEqual(rows, ['Bob', 'David'])"],
  ['node_modules/@linq.ts/knex/README.md', 0, ''],
  ['node_modules/@linq.ts/core/README.md', 0, "assert.equal(total, 92); assert.equal(first.name, 'Alice'); assert.deepEqual(rows.map(u => u.name), ['Bob', 'David'])"],
  ['node_modules/@linq.ts/lq/README.md', 0, "assert.deepEqual(rows, [{ name: 'Bob', age: 30 }]); assert.deepEqual(deptCounts, [{ dept: 'Engineering', n: 1 }])"],
]
try {
  for (const [path, index, checks] of cases) {
    const snippets = [...readFileSync(join(root, path), 'utf8').matchAll(/```ts\n([\s\S]*?)```/g)]
    assert(snippets[index], `${path}: missing snippet ${index}`)
    let source = `import assert from 'node:assert/strict'\n${snippets[index][1]}\n${checks}`
    if (path === 'node_modules/@linq.ts/lq/README.md') {
      // The README assumes a globally declared tag and sync compilation.
      // No runtime global or hand-written memory imports may mask a missed transform.
      const ast = ts.createSourceFile('intro.ts', snippets[index][1], ts.ScriptTarget.Latest, true)
      function checkSyntax(node) {
        const imports = ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) ||
          (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        const awaits = ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier)
        assert(!imports && !awaits, 'lq intro stays import-free and synchronous')
        ts.forEachChild(node, checkSyntax)
      }
      checkSyntax(ast)
    }
    const hasLqTag = /\blq\s*(?:<[^`]*>)?\s*`/.test(source)
    if (hasLqTag) {
      source = `declare const lq: import('@linq.ts/lq/sync-types').SyncLqTag\n${source}`
      const plugin = lqPlugin({ mode: 'compile', flavor: 'sync' })
      const compiled = await plugin.transform(source, join(dir, 'example.ts'))
      assert(compiled, `${path} snippet ${index + 1}: lq tags must be compiled`)
      source = typeof compiled === 'string' ? compiled : compiled.code
      assert(!/\blq\s*(?:<[^`]*>)?\s*`/.test(source), 'all global lq tags must be compiled away')
    }
    const { code } = await transform(source, { loader: 'ts', format: 'esm', target: 'es2022' })
    const file = join(dir, 'example.mjs')
    writeFileSync(file, code)
    execFileSync(process.execPath, [file], { cwd: root, stdio: 'inherit' })
    console.log(`readmes: ${path} snippet ${index + 1} ok`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
