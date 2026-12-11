// Plugin-enabled install check: real plugin compilation succeeds WITH
// documented peers (unplugin + magic-string). Compiles one lq template
// through esbuild with the lqPlugin transform wrapper and asserts lowered
// method-chain output.
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { lqPlugin } from '@linq.ts/lq/plugin'

const source = `
import { from } from '@linq.ts/core'
const users = [{ id: 1, name: 'Alice', age: 30 }]
export const names = await lq\`from u in \${from(users)} where u.age > 25 select u.name\`.toArray()
`

const lq = lqPlugin({ mode: 'compile' })
const wrapper = {
  name: 'lq-consumer-smoke',
  setup(build) {
    build.onLoad({ filter: /entry\.ts$/ }, async (args) => {
      const code = await readFile(args.path, 'utf8')
      const out = lq.transform(code, args.path)
      if (!out) return null
      const text = typeof out === 'string' ? out : out.code
      return { contents: text, loader: 'ts' }
    })
  },
}

const result = await build({
  stdin: { contents: source, loader: 'ts', resolveDir: process.cwd() },
  bundle: true,
  format: 'esm',
  write: false,
  plugins: [wrapper],
})
const out = result.outputFiles?.[0]?.text ?? ''
console.log(`plugin: compiled ${out.length} chars`)
for (const marker of ['.where(', '.select(']) {
  if (!out.includes(marker)) {
    console.error(`plugin: FAIL compiled output missing ${marker}`)
    process.exit(1)
  }
}
if (/from ["']@linq\.ts\/lq["']/.test(out)) {
  console.error('plugin: FAIL compiled output still imports the lq runtime tag')
  process.exit(1)
}
console.log('plugin: real bundler compilation succeeds with documented peers')
