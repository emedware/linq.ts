// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Shared isolated-check helper for executable doc examples.
// Compares JSON snapshots and reports a named mismatch.
export function runIsolatedCheck<T>(name: string, actual: T | (() => T), expected: T): void {
	const value = typeof actual === 'function' ? (actual as () => T)() : actual
	const a = JSON.stringify(value)
	const e = JSON.stringify(expected)
	console.log(`${name}: ${a}`)
	if (a !== e) {
		console.error(`${name} MISMATCH expected ${e} got ${a}`)
		process.exit(1)
	}
}
