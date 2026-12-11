// Part 2: empty state + insert/duplicate/update/delete assertions.
//
// Mutation acknowledgements poll instead of using the harness `waitFor`:
// a timed-out `waitFor` exits the whole process and would orphan the static
// server and browser. Polling records a FAIL and lets the run finish.
async function waitForAck(browser, check, label, expr, want, timeoutMs = 12000) {
	// Probe via an object literal: the harness passes `{...}` through
	// untouched, while bare member/boolean expressions get mis-wrapped.
	const deadline = Date.now() + timeoutMs
	for (;;) {
		const cur = (await browser.evalPage(`{ value: (${expr}) }`))?.value
		const hit = typeof want === 'boolean' ? cur === want : String(cur ?? '').includes(want)
		if (hit) return cur
		if (Date.now() > deadline) {
			check(label, false, JSON.stringify(cur))
			return cur
		}
		await new Promise((r) => setTimeout(r, 500))
	}
}

export async function part2(browser, check) {
	await browser.evalPage(`
		const s = document.getElementById('f-category-filter');
		s.value = 'zzz-none';
		s.dispatchEvent(new Event('change'));
	`)
	await browser.waitFor(`document.getElementById('empty').textContent.length > 0`)
	const empty = await browser.evalPage(`({
		text: document.getElementById('empty').textContent,
		rows: document.querySelectorAll('#rows tr').length,
	})`)
	check('empty state with no stale rows', empty.rows === 0 && /No items match/.test(empty.text), JSON.stringify(empty))

	await browser.evalPage(`
		const s = document.getElementById('f-category-filter');
		s.value = 'all';
		s.dispatchEvent(new Event('change'));
	`)
	await browser.waitFor(`document.getElementById('count').textContent.includes('of 8 item')`)

	await browser.evalPage(`
		document.getElementById('f-id').value = '9';
		document.getElementById('f-crud-name').value = 'Iodine';
		document.getElementById('f-crud-category').value = 'tools';
		document.getElementById('f-qty').value = '6';
		document.getElementById('do-insert').click();
	`)
	await waitForAck(
		browser,
		check,
		'insert completes',
		`document.getElementById('status').textContent`,
		'inserted #9',
	)
	const afterInsert = await browser.evalPage(`document.getElementById('count').textContent`)
	check('insert grows set to 9', /of 9 item/.test(afterInsert), afterInsert)
	await browser.evalPage(`document.getElementById('do-insert').click()`)
	await waitForAck(
		browser,
		check,
		'duplicate insert shows error',
		`(document.getElementById('error').textContent || '').length > 0`,
		true,
	)
	const dup = await browser.evalPage(`({
		error: document.getElementById('error').textContent,
		count: document.getElementById('count').textContent,
	})`)
	check('duplicate insert shows error', /insert failed/i.test(dup.error), dup.error)
	check('duplicate keeps 9 rows', /of 9 item/.test(dup.count), dup.count)

	await browser.evalPage(`
		document.getElementById('f-id').value = '9';
		document.getElementById('f-qty').value = '1';
		document.getElementById('do-update').click();
	`)
	await waitForAck(
		browser,
		check,
		'update completes',
		`document.getElementById('status').textContent`,
		'updated #9',
	)
	await browser.evalPage(`
		document.getElementById('f-id').value = '3';
		document.getElementById('do-delete').click();
	`)
	await waitForAck(
		browser,
		check,
		'delete completes',
		`document.getElementById('status').textContent`,
		'deleted #3',
	)
	const afterCrud = await browser.evalPage(`document.getElementById('count').textContent`)
	check('update+delete leaves 8 rows', /of 8 item/.test(afterCrud), afterCrud)
}
