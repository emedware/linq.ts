// Part 4: browser cached store — POV isolation, offline temp-id push, reload.
export async function part4(browser, check) {
	const out = await browser.evalPage(`window.__cacheLog ?? 'no-cache-log'`)
	check('cache scenario ran', typeof out === 'string' && out.includes('pull:applied'), String(out))
	check('cache temp id negative', /temp:-\d+/.test(String(out)), String(out))
	check('cache push accepted', String(out).includes('push:accepted'), String(out))
	check('cache POV bob empty', String(out).includes('bob:[]'), String(out))
}
