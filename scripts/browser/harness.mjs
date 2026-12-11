// Shared Chromium harness (zero npm deps): launches headless Chrome with an
// isolated profile, drives it over CDP with the built-in WebSocket client,
// and serves a static dir on a fixed strict port.
// Missing browser binary => nonzero exit with install guidance.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function fail(msg) {
	console.error('browser-harness: ' + msg)
	process.exit(1)
}

const CHROME_CANDIDATES = [
	process.env.CHROME_PATH ?? '',
	join(process.env.HOME ?? '/root', '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome'),
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
]

export function resolveChromeBinary() {
	for (const c of CHROME_CANDIDATES) {
		if (c && existsSync(c)) return c
	}
	fail('no Chromium/Chrome binary found. Install one:\n  npx playwright install chromium\nor set CHROME_PATH=/path/to/chrome')
}

function wsConnect(url) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url)
		ws.addEventListener('error', () => reject(new Error('websocket error')), { once: true })
		ws.addEventListener('open', () => resolve(ws), { once: true })
	})
}

async function connectCdp(wsUrl) {
	const ws = await wsConnect(wsUrl)
	let nextId = 1
	const pending = new Map()
	const eventCbs = new Set()
	ws.addEventListener('message', (ev) => {
		let msg
		try {
			msg = JSON.parse(String(ev.data))
		} catch {
			return
		}
		if (msg.id != null) {
			const slot = pending.get(msg.id)
			if (!slot) return
			pending.delete(msg.id)
			if (msg.error) slot.reject(new Error('CDP error: ' + (msg.error.message ?? JSON.stringify(msg.error))))
			else slot.resolve(msg.result)
			return
		}
		if (msg.method) for (const cb of [...eventCbs]) { try { cb(msg.method, msg.params) } catch {} }
	})
	return {
		send(method, params = {}) {
			const id = nextId++
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject })
				ws.send(JSON.stringify({ id, method, params }))
			})
		},
		onEvent(cb) {
			eventCbs.add(cb)
			return () => { eventCbs.delete(cb) }
		},
		close() {
			ws.close()
		},
	}
}

async function httpJson(url, timeoutMs = 15000) {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		try {
			const res = await fetch(url)
			if (res.ok) return await res.json()
		} catch {
			// not up yet
		}
		if (Date.now() > deadline) throw new Error('timed out waiting for ' + url)
		await new Promise((r) => setTimeout(r, 200))
	}
}

// Launch headless Chromium with an isolated profile (incognito-like).
export async function launchIsolatedBrowser(startUrl) {
	const chrome = resolveChromeBinary()
	const debugPort = 9333 + Math.floor(Math.random() * 6000)
	const profile = join(tmpdir(), 'linq-browser-' + process.pid + '-' + Date.now().toString(36))
	const child = spawn(
		chrome,
		[
			'--headless=new',
			'--no-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu',
			'--incognito',
			'--user-data-dir=' + profile,
			'--remote-debugging-port=' + debugPort,
			'about:blank',
		],
		{ stdio: ['ignore', 'ignore', 'pipe'] }
	)
	let closed = false
	const kill = async () => {
		if (closed) return
		closed = true
		try {
			child.kill('SIGKILL')
		} catch {
			/* already gone */
		}
	}
	let stderr = ''
	child.stderr?.on('data', (d) => {
		stderr += d.toString()
	})
	child.on('error', (err) => {
		console.error('browser-harness: failed to start Chromium (' + chrome + '): ' + err.message)
		process.exit(1)
	})
	process.on('exit', () => {
		try {
			child.kill('SIGKILL')
		} catch {
			/* ignore */
		}
	})

	let tabs
	try {
		tabs = await httpJson(`http://127.0.0.1:${debugPort}/json/list`)
	} catch {
		await kill()
		fail(
			'Chromium did not expose remote debugging on port ' +
				debugPort +
				(stderr ? ':\n' + stderr.slice(-2000) : '.')
		)
	}
	const pageTab = tabs.find((t) => t.webSocketDebuggerUrl) ?? tabs[0]
	if (!pageTab) {
		await kill()
		fail('Chromium exposed no debuggable tabs.')
	}
	const cdp = await connectCdp(pageTab.webSocketDebuggerUrl).catch(async (e) => {
		await kill()
		fail('could not connect to Chromium CDP: ' + e.message)
	})
	await cdp.send('Page.enable')
	await cdp.send('Runtime.enable')

	const waitLoad = () =>
		new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('page load timed out')), 30000)
			cdp.onEvent((method) => {
				if (method === 'Page.loadEventFired') {
					clearTimeout(timer)
					resolve()
				}
			})
		})
	const nav = async (url) => {
		const done = waitLoad()
		await cdp.send('Page.navigate', { url })
		await done
	}
	await nav(startUrl).catch(async (e) => {
		cdp.close()
		await kill()
		fail(e.message + ': ' + startUrl)
	})

	return {
		url: startUrl,
		async evalPage(fn) {
			const res = await cdp.send('Runtime.evaluate', {
				expression: (/^\s*\(\s*\{/.test(fn) || /^\s*\{/.test(fn) ? (/^\s*\(/.test(fn) ? fn : '(' + fn + ')') : /^\s*\(/.test(fn) ? '(' + fn + ')()' : /return|const |let |var |;/.test(fn) ? '(() => {' + fn + '})()' : fn),
				awaitPromise: true,
				returnByValue: true,
			})
			if (res.exceptionDetails) {
				throw new Error(
					'page evaluation failed: ' +
						(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'unknown error')
				)
			}
			return res.result?.value
		},
		async waitFor(fn, timeoutMs = 15000) {
			const deadline = Date.now() + timeoutMs
			for (;;) {
				let value = null
				try {
					value = await this.evalPage(fn)
				} catch {
					// page not ready yet; keep polling
				}
				if (value) return value
				if (Date.now() > deadline) fail('condition not met within ' + timeoutMs + 'ms: ' + fn)
				await new Promise((r) => setTimeout(r, 250))
			}
		},
		async goto(url) {
			await nav(url)
			this.url = url
		},
		async close() {
			cdp.close()
			await kill()
		},
	}
}


// Serve `dir` on a fixed strict `port`. Refuses to run when the port is
// already taken: exit nonzero instead of serving a stale directory.
export async function serveStaticStrict(dir, port) {
	const taken = await fetch('http://127.0.0.1:' + port + '/')
		.then(() => true)
		.catch(() => false)
	if (taken)
		fail(`port ${port} is already in use — refusing to serve ${dir} on a stale port (strictPort).`)

	return new Promise((resolve, reject) => {
		const server = spawn(
			process.execPath,
			[
				'-e',
				`
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[1];
const port = Number(process.argv[2]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(String(req.url).split('?')[0]);
  let file = path.join(dir, urlPath === '/' ? 'index.html' : urlPath.slice(1));
  if (!file.startsWith(dir)) { res.writeHead(403); res.end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) {
    file = path.join(dir, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
server.on('error', (e) => { console.error('static server error: ' + e.message); process.exit(1); });
server.listen(port, '127.0.0.1', () => console.log('serving ' + dir + ' on ' + port));
`,
				dir,
				String(port),
			],
			{ stdio: ['ignore', 'pipe', 'pipe'] }
		)
		let ready = false
		let settled = false
		const done = (fn) => {
			if (settled) return
			settled = true
			fn()
		}
		server.stdout.on('data', (d) => {
			const s = d.toString()
			if (s.includes('serving ' + dir)) {
				ready = true
				done(() =>
					resolve({
						close() {
							return new Promise((res2) => {
								server.on('close', () => res2())
								server.kill('SIGKILL')
								setTimeout(() => res2(), 2000).unref?.()
							})
						},
					})
				)
			}
		})
		// The child reports listen failures via console.error (stderr), not
		// stdout — e.g. EADDRINUSE when a stale server holds the port. Only
		// reject on an actual server error (or early exit), not on benign
		// Node runtime warnings that may also land on stderr.
		let errBuf = ''
		server.stderr.on('data', (d) => {
			errBuf += d.toString()
			if (!ready && /static server error|EADDRINUSE|EACCES/.test(errBuf)) {
				done(() => reject(new Error(errBuf.trim())))
			}
		})
		server.on('close', (code) => {
			if (!ready) {
				done(
					() =>
						reject(
							new Error(
								'static server exited before ready (code ' +
									code +
									') for ' +
									dir +
									' on ' +
									port +
									(errBuf ? ': ' + errBuf.trim() : '')
							)
						)
				)
			}
		})
		server.on('error', (e) => done(() => reject(e)))
		setTimeout(() => {
			if (!ready) done(() => reject(new Error('static server did not start for ' + dir + ' on ' + port)))
		}, 10000).unref?.()
	})
}

// Sheets-test extension: pre-navigation script injection + endpoint
// interception for credential-free fixture checks (task 4.1). The base
// launch/serve surface above is untouched, so the existing IndexedDB check
// keeps its behavior. Sheets interception lives in a separate launcher that
// (a) injects synthetic GIS + fetch fixtures before any page script runs,
// (b) records bearer usage + request summaries with credential redaction,
// (c) blocks unexpected external requests by failing them with a recorded
// endpoint name instead of contacting Google.
export function redactBrowserText(input) {
	return String(input ?? '')
		.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')
		.replace(/ya29\.[A-Za-z0-9._-]+/g, '<redacted-token>')
		.replace(/access_token[^\n]{0,120}/g, 'access_token=<redacted>')
}

export async function launchIsolatedBrowserWithInterception(startUrl, opts = {}) {
	const { preInjectSource = '', allowedHosts = ['127.0.0.1', 'localhost'] } = opts
	const chrome = resolveChromeBinary()
	const debugPort = 9333 + Math.floor(Math.random() * 6000)
	const profile = join(tmpdir(), 'linq-browser-' + process.pid + '-' + Date.now().toString(36))
	const child = spawn(
		chrome,
		[
			'--headless=new',
			'--no-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu',
			'--incognito',
			'--user-data-dir=' + profile,
			'--remote-debugging-port=' + debugPort,
			'about:blank',
		],
		{ stdio: ['ignore', 'ignore', 'pipe'] }
	)
	let closed = false
	const kill = async () => {
		if (closed) return
		closed = true
		try { child.kill('SIGKILL') } catch { /* gone */ }
	}
	let stderr = ''
	child.stderr?.on('data', (d) => { stderr += d.toString() })
	child.on('error', (err) => {
		console.error('browser-harness: failed to start Chromium (' + chrome + '): ' + err.message)
		process.exit(1)
	})
	process.on('exit', () => { try { child.kill('SIGKILL') } catch { /* ignore */ } })
	let tabs
	try { tabs = await httpJson(`http://127.0.0.1:${debugPort}/json/list`) }
	catch { await kill(); fail('Chromium did not expose remote debugging on port ' + debugPort + (stderr ? ':\n' + stderr.slice(-2000) : '.')) }
	const pageTab = tabs.find((t) => t.webSocketDebuggerUrl) ?? tabs[0]
	if (!pageTab) { await kill(); fail('Chromium exposed no debuggable tabs.') }
	const cdp = await connectCdp(pageTab.webSocketDebuggerUrl).catch(async (e) => {
		await kill(); fail('could not connect to Chromium CDP: ' + e.message)
	})
	await cdp.send('Page.enable')
	await cdp.send('Runtime.enable')
	await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
	const trace = { requests: [], blocked: [], bearerUsed: false }
	if (preInjectSource) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: preInjectSource })
	cdp.onEvent(async (method, params) => {
		if (method !== 'Fetch.requestPaused') return
		const url = params.request?.url ?? ''
		let host = ''
		try { host = new URL(url).hostname } catch { host = '' }
		const isLocal = allowedHosts.includes(host) || url.startsWith('data:') || url.startsWith('blob:')
		const headers = params.request?.headers ?? {}
		const auth = headers.Authorization ?? headers.authorization ?? ''
		if (typeof auth === 'string' && auth.startsWith('Bearer ')) trace.bearerUsed = true
		if (isLocal) {
			trace.requests.push({ url: redactBrowserText(url), method: params.request?.method ?? 'GET' })
			try { await cdp.send('Fetch.continueRequest', { requestId: params.requestId }) } catch { /* closed */ }
			return
		}
		trace.blocked.push(redactBrowserText(url))
		try { await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }) } catch { /* closed */ }
	})
	const waitLoad = () => new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('page load timed out')), 30000)
		cdp.onEvent((method) => { if (method === 'Page.loadEventFired') { clearTimeout(timer); resolve() } })
	})
	const nav = async (url) => { const done = waitLoad(); await cdp.send('Page.navigate', { url }); await done }
	await nav(startUrl).catch(async (e) => { cdp.close(); await kill(); fail(e.message + ': ' + startUrl) })
	return {
		url: startUrl,
		trace,
		async evalPage(fn) {
			const res = await cdp.send('Runtime.evaluate', {
				expression: (/^\s*\(\s*\{/.test(fn) || /^\s*\{/.test(fn) ? (/^\s*\(/.test(fn) ? fn : '(' + fn + ')') : /^\s*\(/.test(fn) ? '(' + fn + ')()' : /return|const |let |var |;/.test(fn) ? '(() => {' + fn + '})()' : fn),
				awaitPromise: true,
				returnByValue: true,
			})
			if (res.exceptionDetails) throw new Error('page evaluation failed: ' + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'unknown error'))
			return res.result?.value
		},
		async waitFor(fn, timeoutMs = 15000) {
			const deadline = Date.now() + timeoutMs
			for (;;) {
				let value = null
				try { value = await this.evalPage(fn) } catch { /* not ready */ }
				if (value) return value
				if (Date.now() > deadline) fail('condition not met within ' + timeoutMs + 'ms: ' + fn)
				await new Promise((r) => setTimeout(r, 250))
			}
		},
		async goto(url) { await nav(url); this.url = url },
		async close() { cdp.close(); await kill() },
	}
}
