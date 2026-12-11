// Part 3: reload persistence, delete-all empty reload, marker exclusion, reset.
// Mutation acknowledgements use polling loops (not harness waitFor, which
// exits the process on timeout and would orphan the server/browser).
async function waitStatus(browser, check, label, needle, dumpFn) {
	for (let i = 0; i < 10; i++) {
		await new Promise((r) => setTimeout(r, 1500))
		const cur = await browser.evalPage(`({
			status: document.getElementById('status').textContent,
			error: document.getElementById('error').textContent,
			count: document.getElementById('count').textContent,
		})`)
		if ((cur.status ?? '').includes(needle)) return true
		if (i === 9) {
			check(label, false, JSON.stringify(dumpFn ? await dumpFn() : cur))
			return false
		}
	}
	return false
}

export async function part3(browser, check, URL) {
	await browser.goto(URL)
	await browser.waitFor(`document.getElementById('status')?.textContent === 'ready'`)
	const reloaded = await browser.evalPage(`({
		count: document.getElementById('count').textContent,
		ids: [...document.querySelectorAll('#rows tr')].map((tr) => tr.dataset.id + ':' + tr.dataset.quantity),
	})`)
	check('reload keeps 8 rows', /of 8 item/.test(reloaded.count), JSON.stringify(reloaded))
	check('reload has updated #9 qty 1', reloaded.ids.some((s) => s.startsWith('9:1')), JSON.stringify(reloaded.ids))
	check('reload lacks deleted #3', !reloaded.ids.some((s) => s.startsWith('3:')), JSON.stringify(reloaded.ids))

	await browser.evalPage(`document.getElementById('do-delete-all').click()`)
	if (!(await waitStatus(browser, check, 'delete-all completes', 'deleted all', null))) return
	for (let i = 0; i < 10; i++) {
		await new Promise((r) => setTimeout(r, 1500))
		const count = await browser.evalPage(`document.getElementById('count').textContent`)
		if ((count ?? '').includes('of 0 item')) break
		if (i === 9) check('delete-all renders empty', false, JSON.stringify(count))
	}
	await browser.goto(URL)
	await browser.waitFor(`document.getElementById('status')?.textContent === 'ready'`)
	const wiped = await browser.evalPage(`({
		count: document.getElementById('count').textContent,
		ids: [...document.querySelectorAll('#rows tr')].map((tr) => tr.dataset.id),
	})`)
	check('delete-all reload stays empty', /of 0 item/.test(wiped.count) && wiped.ids.length === 0, JSON.stringify(wiped))
	check('marker never listed', !wiped.ids.includes('-1'), JSON.stringify(wiped.ids))

	await browser.evalPage(`document.getElementById('do-reset').click()`)
	if (!(await waitStatus(browser, check, 'reset completes', 'fixture reset', null))) return
	const reset = await browser.evalPage(`({
		count: document.getElementById('count').textContent,
		first: [...document.querySelectorAll('#rows tr')].map((tr) => tr.dataset.id),
	})`)
	check(
		'reset restores 8 seeded rows',
		/of 8 item/.test(reset.count) && JSON.stringify(reset.first) === '["3","6","8"]',
		JSON.stringify(reset),
	)
}
