// Deployment stub: wire createAppsScriptCoordinator + createAppsScriptDoPost
// here with your authenticated SheetsTransport and synchronous native
// batchUpdate adapter, then deploy as a web app (see README.md).
// Web-app settings (choose at deploy time, NOT in this manifest):
//   executeAs: USER_DEPLOYING ("Execute as me")
//   access: MYSELF (or DOMAIN for Workspace apps) — authenticated only.
// function doPost(e) { /* return coordinatorDoPost(e); */ }
// Quota admission (add-sheets-request-scheduler): wire a shared ledger so
// concurrent doPost invocations cannot both consume the same allowance.
// The store RELOADS the persisted ledger before every mutation and is
// FAIL-CLOSED on persist errors; atomicity across truly simultaneous
// invocations requires the script lock (its tryLock serializes the short
// ledger read-modify-write via Options.lock below) — without it, reload +
// persist still prevents stale double-spend across sequential invocations
// but two simultaneous invocations can race.
//   const admission = new AppsScriptSheetsAdmissionStore({
//     get: (k) => PropertiesService.getScriptProperties().getProperty(k),
//     set: (k, v) => PropertiesService.getScriptProperties().setProperty(k, v),
//   }, undefined, { lock: LockService.getScriptLock() })
//   const coordinator = createAppsScriptCoordinator({ transport, batch,
//     syncTransport, syncBatch, admission, admissionCost: 8,
//     admissionPrincipalKey: 'deploy-owner' }) // stable, non-secret
// Exhausted capacity returns { outcome: 'quota-deferred', retryAfterMs,
// quotaScope } synchronously — never sleeping through the quota window.
// The ledger lock is held only for the short reserve; after admitting, the
// coordinator takes the business critical section separately, charges
// every actual Google call against the per-operation budget, and exits
// (deferring) rather than sleeping if the budget runs out mid-preflight.
