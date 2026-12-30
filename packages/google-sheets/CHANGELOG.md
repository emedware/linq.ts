# @linq.ts/google-sheets changelog

## 0.1.1 (unreleased)

- Added optional write coordination through a deployed Apps Script endpoint. `CoordinatedGoogleSheetsStore` reads directly and routes writes and table preparation through a shared script lock. The package includes the Apps Script files.
- Added `/scheduling` for quota-aware request dispatch and centralized retries. The scheduler accounts for participating requests and handles rate limits from other traffic sharing the quota.
- Added `/cache` and `/cache-server` for offline tables. Scans detect manual edits and deletions, check existing keys before allocation and treat formula columns as read-only. The coordinator lock covers participating writers only.
- Batch receipts commit with accepted mutations so retries return the original result. Later formula changes arrive on the next pull. Maintenance removes expired records and forces stale cursors to reset when deletion history is no longer available.
- Updated queries for Core 0.1.2. Unsupported sequence operations such as `zip` and `chunk` fail explicitly without downloading the sheet.
- Requires `@linq.ts/core` `^0.1.2` for the new sequence methods. Later 0.1.x patches are accepted automatically.
