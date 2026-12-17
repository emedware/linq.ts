// Part 4: browser cached store — POV isolation, offline temp-id push, reload.
export async function part4(browser, check) {
	const out = await browser.evalPage(`window.__cacheLog ?? 'no-cache-log'`)
	check('cache scenario ran', typeof out === 'string' && out.includes('pull:applied'), String(out))
	check('cache temp id negative', /temp:-\d+/.test(String(out)), String(out))
	check('cache push accepted', String(out).includes('push:accepted'), String(out))
	check('cache POV bob empty', String(out).includes('bob:[]'), String(out))
	// Durable batches (add-durable-client-batches): lost ack after commit,
	// journal retained possibly-sent, recovery replays without duplicates.
	check('cache lost ack pauses', String(out).includes('lostPush:reconciliation-required'), String(out))
	check('cache journal possibly-sent', String(out).includes('journal:possibly-sent'), String(out))
	check('cache recover accepted', String(out).includes('recover:accepted'), String(out))
	check('cache remote has no duplicate', String(out).includes('remote:3'), String(out))
	// Auto-sync (add-auto-cache-sync 3.2): leader election, offline flap,
	// failover takeover, conflict barrier, status/reset.
	check('auto leader A only', String(out).includes('leaderA:true') && String(out).includes('leaderB:false'), String(out))
	check('auto offline pauses leader', String(out).includes('offlineRows:false'), String(out))
	check('auto reconnect syncs', String(out).includes('reconnected:true'), String(out))
	check('auto failover leader B', String(out).includes('failoverLeaderB:true'), String(out))
	check('auto failover synced', String(out).includes('failoverSynced:true'), String(out))
	check('auto conflict pending', String(out).includes('conflictPending:true'), String(out))
	check('auto conflict not pushed', String(out).includes('conflictNotPushed:true'), String(out))
	check('auto conflict cleared by resolve', String(out).includes('conflictCleared:true'), String(out))
	check('auto reset purges pending', String(out).includes('pendingBeforeReset:1') && String(out).includes('pendingAfterReset:0'), String(out))
}
