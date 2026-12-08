import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

for (const file of ['dist/bundle.js', 'dist/bundle.min.js']) {
	const raw = readFileSync(file)
	const gz = gzipSync(raw)
	console.log(`${file}: ${raw.length} bytes (gzip ${gz.length} bytes)`)
}
