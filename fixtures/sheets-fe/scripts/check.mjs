// Credential-free packed sheets-fe browser check (tasks 4.2-4.3).
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchIsolatedBrowserWithInterception, redactBrowserText, serveStaticStrict } from '../../../scripts/browser/harness.mjs'
import { part2 } from './check-part2.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, '..', 'dist')
const PORT = 5274
const URL = 'http://127.0.0.1:' + PORT + '/'

if (!existsSync(join(dist, 'index.html'))) {
  console.error('sheets-browser: production build missing at ' + dist + '/index.html.')
  process.exit(1)
}

const preInjectSource = readFileSync(join(here, 'mock-preinject.js'), 'utf8')

let failures = 0
function check(name, cond, detail) {
  if (cond) { console.log('ok: ' + name) }
  else { failures += 1; console.error('FAIL: ' + name + (detail ? ' -- ' + redactBrowserText(detail) : '')) }
}
async function ack(browser, label, expr, want, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 15000)
  for (;;) {
    let cur2 = null
    try { cur2 = await browser.evalPage('({ value: (' + expr + ') })') } catch (e) { cur2 = null }
    const v = String((cur2 && cur2.value) || '')
    if (v.indexOf(want) >= 0) return v
    if (Date.now() > deadline) { check(label, false, JSON.stringify(v.slice(0, 300))); return v }
    await new Promise(function (r) { setTimeout(r, 500) })
  }
}

const server = await serveStaticStrict(dist, PORT)
const browser = await launchIsolatedBrowserWithInterception(URL, { preInjectSource })
try {
  await browser.waitFor("document.getElementById('status') && document.getElementById('status').textContent.length > 0", 20000)
  await browser.evalPage("document.getElementById('spreadsheet').value = 'mock-spreadsheet'")
  await browser.evalPage("document.getElementById('login').click()")
  await ack(browser, 'login completes with synthetic token', "document.getElementById('status').textContent", 'logged in')
  const tables = await browser.evalPage("document.getElementById('tables').textContent.slice(0, 500)")
  check('discovers Users table', /Users/.test(tables || '') && /id:NUMBER/.test(tables || ''), tables)
  await browser.evalPage("document.getElementById('query').click()")
  await ack(browser, 'query returns seeded rows', "document.getElementById('rows').textContent", 'Ada')
  await browser.evalPage("document.getElementById('prepare').click()")
  await ack(browser, 'prepare attaches metadata', "document.getElementById('out').textContent", 'prepared')
  await browser.evalPage("document.getElementById('rowjson').value = JSON.stringify({ id: 3, name: 'Cy' }); document.getElementById('matchjson').value = JSON.stringify({ id: 3 });")
  await browser.evalPage("document.getElementById('insert').click()")
  await ack(browser, 'insert affects one row', "document.getElementById('out').textContent", 'insert: affected=1')
  await browser.evalPage("document.getElementById('rowjson').value = JSON.stringify({ name: 'Cy2' })")
  await browser.evalPage("document.getElementById('update').click()")
  await ack(browser, 'update affects one row', "document.getElementById('out').textContent", 'update: affected=1')
  await browser.evalPage("document.getElementById('delete').click()")
  await ack(browser, 'delete affects one row', "document.getElementById('out').textContent", 'delete: affected=1')
  const trace = await browser.evalPage("window.__sheetsSummary()")
  check('packed transport issued Sheets requests', /fetch/.test(trace || ''), trace)
  const sheetsUrls = await browser.evalPage("window.__sheetsUrls()")
  check('requests target the Sheets API host', String(sheetsUrls || '').indexOf('sheets.googleapis.com') >= 0, sheetsUrls)
  const outText = await browser.evalPage("document.getElementById('out').textContent.slice(0, 2000)")
  check('no token in visible log', !(outText || '').includes('synthetic-token'), (outText || '').slice(0, 200))
  const stored = await browser.evalPage("window.__storageDump || 'no-dump'")
  check('no token persisted to storage', !String(stored || '').includes('synthetic-token'), stored)
  await browser.evalPage("document.getElementById('logout').click()")
  await ack(browser, 'logout clears login', "document.getElementById('status').textContent", 'logged out')
  await part2(browser, check, ack)
  const blocked = await browser.evalPage("window.__sheetsBlocked ? window.__sheetsBlocked() : 'none'")
  void blocked
  if (browser.trace.blocked.length > 0) check('no unexpected external requests', false, browser.trace.blocked.join('; ').slice(0, 400))
  else console.log('ok: no unexpected external requests')
} finally {
  await browser.close()
  await server.close()
}

if (failures > 0) { console.error('browser-check: ' + failures + ' failure(s)'); process.exit(1) }
console.log('browser-check: sheets-fe packed fixture passed (mocked GIS + Sheets, no Google access)')
