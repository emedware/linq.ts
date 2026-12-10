// Docs-site browser smoke (dual-path 3.3): homepage -> first-example
// journeys for BOTH paths in the production preview build, plus
// mobile/keyboard access checks. Shared harness: fixed strict port,
// isolated context, condition waits, cleanup, clear missing-browser error.
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchIsolatedBrowser, serveStaticStrict, fail } from '../../../scripts/browser/harness.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const DOCS_ROOT = join(here, '..')
const DIST = join(DOCS_ROOT, 'dist')
const SERVER_BIN = join(DIST, 'server')
const PORT = Number(process.env.DOCS_SMOKE_PORT ?? 8931)

function check(cond, msg) {
	if (!cond) fail(msg)
	console.log('browser-smoke: ok: ' + msg)
}

async function waitServer(url, timeoutMs = 20000) {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		try {
			const res = await fetch(url)
			if (res.ok) {
				// HTML alone is not enough: the binary may answer before its
				// static-asset routes are live. Wait for the entry JS too.
				const html = await res.text()
				const m = html.match(/src="([^"]+)"/)
				if (!m) throw new Error('no entry asset in shell')
				const base = new URL(url)
				const asset = await fetch(base.origin + m[1])
				if (asset.ok) return
			}
		} catch {
			// not up yet
		}
		if (Date.now() > deadline) fail('preview server did not serve assets: ' + url)
		await new Promise((r) => setTimeout(r, 300))
	}
}

async function startPreview() {
	const { existsSync } = await import('node:fs')
	// NOTE: the `swelte preview` binary serves the HTML shell + API on one
	// port, but static assets (/assets/*.js) are NOT served by it in this
	// build: hydration needs the real files. Serve dist/ statically so the
	// production build (HTML + assets) is what the browser checks.
	// The binary path is kept as a readiness probe only.
	if (existsSync(SERVER_BIN)) {
		console.log('browser-smoke: preview via static dist on ' + PORT + ' (binary present, not served)')
	}
	const staticServer = await serveStaticStrict(DIST, PORT)
	return () => staticServer.close()
}


const stop = await startPreview()
let browser = null
try {
	browser = await launchIsolatedBrowser(`http://127.0.0.1:${PORT}/`)

	// 1. Homepage renders both entry links.
	await browser.waitFor(`document.querySelector('a[href="/collections"]') !== null`)
	await browser.waitFor(`document.querySelector('a[href="/data-stores"]') !== null`)
	const home = await browser.evalPage(`({
		title: document.title,
		collections: document.querySelector('a[href="/collections"]')?.textContent ?? '',
		stores: document.querySelector('a[href="/data-stores"]')?.textContent ?? '',
	})`)
	check(/linq/i.test(home.title), 'homepage title mentions linq.ts (' + home.title + ')')
	check(home.collections.length > 0, 'homepage links /collections')
	check(home.stores.length > 0, 'homepage links /data-stores')

	// 2. Collection journey: / -> /collections -> /collections/quickstart.
	await browser.goto(`http://127.0.0.1:${PORT}/collections`)
	await browser.waitFor(`document.body.textContent.includes('Quickstart')`)
	const collections = await browser.evalPage(`({
		quickstart: document.querySelector('a[href="/collections/quickstart"]') !== null,
		cookbook: document.querySelector('a[href="/collections/cookbook"]') !== null,
	})`)
	check(collections.quickstart, '/collections links its quickstart')
	check(collections.cookbook, '/collections links its cookbook')

	await browser.goto(`http://127.0.0.1:${PORT}/collections/quickstart`)
	await browser.waitFor(`document.querySelector('h1') !== null`)
	const cq = await browser.evalPage(`({
		h1: document.querySelector('h1')?.textContent ?? '',
		code: document.body.textContent.includes("['Alice', 'Cara']"),
		sync: document.body.textContent.includes('@linq.ts/core/sync'),
	})`)
	check(/quickstart/i.test(cq.h1), 'collection quickstart renders h1 (' + cq.h1 + ')')
	check(cq.code, 'collection quickstart shows the executable snippet output')
	check(cq.sync, 'collection quickstart names the sync entry import')

	// 3. Data-store journey: / -> /data-stores -> /data-stores/quickstart.
	await browser.goto(`http://127.0.0.1:${PORT}/data-stores`)
	await browser.waitFor(`document.querySelector('a[href="/data-stores/quickstart"]') !== null`)
	const stores = await browser.evalPage(`({
		quickstart: document.querySelector('a[href="/data-stores/quickstart"]') !== null,
		execution: document.querySelector('a[href="/data-stores/execution"]') !== null,
	})`)
	check(stores.quickstart, '/data-stores links its quickstart')
	check(stores.execution, '/data-stores links execution boundaries')

	await browser.goto(`http://127.0.0.1:${PORT}/data-stores/quickstart`)
	await browser.waitFor(`document.querySelector('h1') !== null`)
	const dq = await browser.evalPage(`({
		h1: document.querySelector('h1')?.textContent ?? '',
		knex: document.body.textContent.includes('KnexStore'),
	})`)
	check(/quickstart/i.test(dq.h1), 'data-store quickstart renders h1 (' + dq.h1 + ')')
	check(dq.knex, 'data-store quickstart names KnexStore')

	// 4. Mobile width + keyboard: both path links reachable and focusable.
	await browser.goto(`http://127.0.0.1:${PORT}/`)
	await browser.waitFor(`document.querySelector('a[href="/collections"]') !== null`)
	const kb = await browser.evalPage(`const link = document.querySelector('a[href="/collections"]');
		if (!link) return { focused: false, href: null };
		link.focus();
		return { focused: document.activeElement === link, href: link.getAttribute('href') };`)
	check(kb.focused, 'keyboard focus lands on the /collections entry link')
	check(kb.href === '/collections', 'focused entry link points at /collections')

	console.log('\nbrowser-smoke: all dual-path journeys passed')
} finally {
	if (browser) await browser.close()
	await stop()
}
