// Browser checks for the idb-browser fixture: serve the production build on
// the fixed strict port, drive it with the shared isolated-Chromium harness,
// and assert inventory CRUD/persistence/reset/error behavior end to end.
// Zero npm deps; missing browser binary exits nonzero with install guidance.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchIsolatedBrowser, serveStaticStrict } from '../../../scripts/browser/harness.mjs'
import { part2 } from './check-part2.mjs'
import { part3 } from './check-part3.mjs'
import { part4 } from './check-part4.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, '..', 'dist')
const PORT = 5313
const URL = `http://127.0.0.1:${PORT}/`

let failures = 0
function check(name, cond, detail = '') {
	if (cond) {
		console.log(`ok: ${name}`)
	} else {
		failures += 1
		console.error(`FAIL: ${name}${detail ? ' — ' + detail : ''}`)
	}
}

const server = await serveStaticStrict(dist, PORT)
const browser = await launchIsolatedBrowser(URL)
try {
	await browser.waitFor(`document.getElementById('status')?.textContent === 'ready'`)
	const seed = await browser.evalPage(`({
		rows: [...document.querySelectorAll('#rows tr')].map((tr) => tr.dataset.id),
		count: document.getElementById('count').textContent,
		groups: [...document.querySelectorAll('#groups li')].map((li) => li.textContent),
	})`)
	check('seed page 1 ids 3,6,8', JSON.stringify(seed.rows) === '["3","6","8"]', JSON.stringify(seed.rows))
	check('seed count 8', /showing 3 of 8/.test(seed.count ?? ''), seed.count)
	check('seed has 4 groups', seed.groups.length === 4, JSON.stringify(seed.groups))

	await browser.evalPage(`
		document.getElementById('f-category-filter').value = 'veg';
		document.getElementById('f-category-filter').dispatchEvent(new Event('change'));
	`)
	await browser.waitFor(`document.getElementById('count').textContent.includes('of 2 item')`)
	const veg = await browser.evalPage(`[...document.querySelectorAll('#rows tr')].map((tr) => tr.dataset.id)`)
	check('veg filter ids 3,5', JSON.stringify(veg) === '["3","5"]', JSON.stringify(veg))

	await browser.evalPage(`
		const s = document.getElementById('f-category-filter');
		s.value = 'all';
		s.dispatchEvent(new Event('change'));
	`)
	await browser.waitFor(`document.getElementById('count').textContent.includes('of 8 item')`)
	await browser.evalPage(`document.getElementById('page-next').click()`)
	await browser.waitFor(`document.getElementById('count').textContent.includes('page 2 of 3')`)
	const p2 = await browser.evalPage(`[...document.querySelectorAll('#rows tr')].map((tr) => tr.dataset.id)`)
	check('page 2 ids 1,2,5', JSON.stringify(p2) === '["1","2","5"]', JSON.stringify(p2))

	await part2(browser, check)
	await part3(browser, check, URL)
	await part4(browser, check)
} finally {
	await browser.close()
	await server.close()
}

if (failures > 0) {
	console.error(`browser-check: ${failures} failure(s)`)
	process.exit(1)
}
console.log('browser-check: all assertions passed')
