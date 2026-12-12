import { expect } from 'chai'
import { configureTypeScriptPlugin } from '../src/extension'
import init from '../src/index'

describe('VS Code custom-tag configuration', () => {
	it('forwards startup and relevant live settings to the TS plugin and disposes its listener', async () => {
		let tag = 'linq'
		let listener: ((e: { affectsConfiguration(key: string): boolean }) => void) | undefined
		const calls: unknown[] = []
		const subscriptions: { dispose(): void }[] = []
		const host = {
			extensions: {
				getExtension: (id: string) => {
					expect(id).to.equal('vscode.typescript-language-features')
					return {
						activate: async () => ({
							getAPI: (version: number) => {
								expect(version).to.equal(0)
								return { configurePlugin: (...args: unknown[]) => calls.push(args) }
							},
						}),
					}
				},
			},
			workspace: {
				getConfiguration: () => ({ get: () => tag }),
				onDidChangeConfiguration: (cb: typeof listener) => {
					listener = cb
					return {
						dispose: () => {
							listener = undefined
						},
					}
				},
			},
		}
		await configureTypeScriptPlugin(host as never, { subscriptions })
		expect(calls).to.deep.equal([['lq-editors', { tagName: 'linq' }]])
		tag = 'query'
		listener?.({ affectsConfiguration: () => false })
		expect(calls).to.have.length(1)
		listener?.({ affectsConfiguration: (key) => key === 'lq.tagName' })
		expect(calls[1]).to.deep.equal(['lq-editors', { tagName: 'query' }])
		for (const subscription of subscriptions) subscription.dispose()
		expect(listener).to.equal(undefined)
	})

	it('handles a missing or unavailable TypeScript API', async () => {
		for (const extension of [undefined, { activate: async () => ({}) }]) {
			await configureTypeScriptPlugin({ extensions: { getExtension: () => extension } } as never, {
				subscriptions: [],
			})
		}
	})

	it('updates existing and future projects through the module hook, preserving tsconfig precedence', () => {
		const plugin = init()
		const source = 'const q = linq`from u in ${users} where missing > 0 select u`'
		const service = (tagName?: string) =>
			plugin.create({
				languageService: { getSemanticDiagnostics: () => [] },
				languageServiceHost: { readFile: () => source },
				project: {
					getCompilerOptions: () => ({ plugins: tagName ? [{ name: 'lq-editors', tagName }] : [] }),
				},
			})
		const existing = service()
		const explicit = service('linq')
		expect(existing.getSemanticDiagnostics?.('f.ts')).to.have.length(0)
		plugin.onConfigurationChanged({ tagName: 'linq' })
		expect(existing.getSemanticDiagnostics?.('f.ts')).to.have.length(1)
		expect(service().getSemanticDiagnostics?.('f.ts')).to.have.length(1)
		plugin.onConfigurationChanged({ tagName: 'other' })
		expect(existing.getSemanticDiagnostics?.('f.ts')).to.have.length(0)
		expect(explicit.getSemanticDiagnostics?.('f.ts')).to.have.length(1)
	})
})
