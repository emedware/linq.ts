// Part 2: logout/expired-auth, formula-overwrite, uncertain-append (task 4.3).
// Runs inside the same browser/server session as check.mjs: flips mock flags
// via page eval, drives the packed UI, asserts contextual errors, bearer use,
// no token leakage, no formula replacement write, exactly one uncertain append.
import { redactBrowserText } from '../../../scripts/browser/harness.mjs'

export async function part2(browser, check, ack) {
  // Logout already covered in part 1; now expired-auth: force 401s then query.
  await browser.evalPage("window.__sheetsMock.forceAuthError = true")
  await browser.evalPage("document.getElementById('spreadsheet').value = 'mock-spreadsheet'")
  await browser.evalPage("document.getElementById('login').click()")
  await ack(browser, 're-login under forced 401', "document.getElementById('status').textContent", 'logged in')
  await browser.evalPage("document.getElementById('query').click()")
  const authOut = await ack(browser, 'expired auth surfaces AUTH error', "document.getElementById('out').textContent", 'AUTH')
  check('auth error is contextual without token', /AUTH/.test(authOut || ''), (authOut || '').slice(0, 300))
  const outText = await browser.evalPage("document.getElementById('out').textContent.slice(0, 2000)")
  check('no token in auth error output', !(outText || '').includes('synthetic-token'), (outText || '').slice(0, 200))
  await browser.evalPage("window.__sheetsMock.forceAuthError = false")
  // Uncertain append: next append raises indeterminate; UI reports it; exactly one attempt.
  await browser.evalPage("document.getElementById('query').click()")
  await ack(browser, 're-query after auth recovery', "document.getElementById('rows').textContent", 'Ada')
  const before = await browser.evalPage('window.__sheetsMock.appendCalls')
  await browser.evalPage('window.__sheetsMock.uncertainAppend = true')
  await browser.evalPage("document.getElementById('rowjson').value = JSON.stringify({ id: 9, name: 'Zed' })")
  await browser.evalPage("document.getElementById('insert').click()")
  const indet = await ack(browser, 'uncertain append reports indeterminate', "document.getElementById('out').textContent", 'INDETERMINATE')
  check('indeterminate outcome is explicit', /INDETERMINATE/.test(indet || ''), (indet || '').slice(0, 300))
  await browser.evalPage('window.__sheetsMock.uncertainAppend = false')
  const after = await browser.evalPage('window.__sheetsMock.appendCalls')
  check('exactly one uncertain append attempt', Number(after) === Number(before) + 1, 'before=' + before + ' after=' + after)
  // Formula-overwrite: patching the formula-flagged row reports FORMULA_CELL
  // and records no replacement write for that attempt.
  await browser.evalPage("document.getElementById('query').click()")
  await ack(browser, 're-query for formula step', "document.getElementById('rows').textContent", 'Ada')
  const writesBefore = await browser.evalPage('window.__sheetsMock.formulaWrites')
  await browser.evalPage("document.getElementById('matchjson').value = JSON.stringify({ id: 1 })")
  await browser.evalPage("document.getElementById('rowjson').value = JSON.stringify({ total: 999 })")
  await browser.evalPage("document.getElementById('update').click()")
  const formulaOut = await ack(browser, 'formula overwrite rejected', "document.getElementById('out').textContent", 'FORMULA_CELL')
  check('formula error is contextual', /FORMULA_CELL/.test(formulaOut || ''), (formulaOut || '').slice(0, 300))
  const writesAfter = await browser.evalPage('window.__sheetsMock.formulaWrites')
  check('no replacement write for formula attempt', Number(writesAfter) === Number(writesBefore), 'before=' + writesBefore + ' after=' + writesAfter)
  const redacted = redactBrowserText('Bearer synthetic-token-trace')
  check('failure artifacts carry no bearer material', redacted.indexOf('synthetic-token-trace') < 0, redacted)
  // Scheduling scenarios (task 5.2): queued abort, two transports sharing one
  // scheduler, server quota-deferral, journal recovery after close/reopen.
  await browser.evalPage("window.__schedulingPromise = window.__runSchedulingScenarios()")
  let schedResult = null
  // evalPage awaits promises (awaitPromise), so one eval drives the whole
  // scenario to completion and returns the JSON result by value.
  try {
    const j = await browser.evalPage('window.__schedulingPromise')
    if (j && String(j).indexOf('{') >= 0) schedResult = JSON.parse(String(j))
  } catch (e) {
    check('scheduling scenarios ran', false, String(e).slice(0, 300))
  }
  check('scheduling scenarios ran', !!schedResult, JSON.stringify(schedResult).slice(0, 300))
  if (schedResult) {
    check('queued abort never dispatched', schedResult.abortOutcome === 'SheetsScheduleCancelledError' && schedResult.abortDispatched === 1, JSON.stringify(schedResult))
    check('shared scheduler absorbed quota burst across transports', schedResult.sharedProbeTables === 1 && schedResult.quotaHits >= 1, JSON.stringify(schedResult))
    check('server deferral kept promise and resent same requestId', schedResult.deferOutcome === 'ok' && Array.isArray(schedResult.deferIds) && schedResult.deferIds.length === 2 && schedResult.deferIds[0] === 'browser-defer-1' && schedResult.deferIds[1] === 'browser-defer-1', JSON.stringify(schedResult))
    check('journal envelope recovered after close/reopen with identity intact', !!schedResult.journalRecovered && schedResult.journalRecovered.requestId === 'browser-journal-1' && String(schedResult.journalRecovered.payloadJson || '').indexOf('browser-journal-1') >= 0 && (schedResult.journalSecond === 'completed' || schedResult.journalSecond === 'acknowledged') && Array.isArray(schedResult.journalDispatchIds) && schedResult.journalDispatchIds.every((id) => id === 'browser-journal-1'), JSON.stringify(schedResult))
  }
}
