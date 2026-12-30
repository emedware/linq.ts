# Tasks

## 1. Listener contract and signals

- [ ] 1.1 Export the optional core/watch entry and document its types. Compile sync, async and keyed ObservedQuery examples, reject chaining, writes and read() in type tests and verify ordinary Queryable implementations still compile.
- [ ] 1.2 Implement generation tracking, toArray(), dirty, manual invalidation and hint callbacks. Test independent readers, zero evaluation for hints, failed reads and concurrent signals.
- [ ] 1.3 Add coverage, optional provider events, host subscription and teardown. Test a fake external writer, reconnect, callback isolation and disposal. Document coverage in apps/docs-site.

## 2. Result observation

- [ ] 2.1 Implement isolated snapshots and changed(). Test direct in-place edits while clean, consumer mutation, equality overrides, unsupported values and one-shot rejection.
- [ ] 2.2 Implement keyed changes(). Test first read, duplicate rejection without acknowledgement, filter transitions, updates, key changes and order-only differences.
- [ ] 2.3 Implement exact subscriptions with independent delivery state. Test initial delivery, hidden edits, coalescing, in-flight refresh, errors and unsubscribe. Add a docs-site example showing that delivery preserves unread differences.

- [ ] 2.4 Add toList(), toHashSet(), toDictionary() and toLookup(). Verify parity for both flavors, single evaluation, full ordered baselines after lossy conversions and selector failure recovery. Document all five materializers and the final watch step in apps/docs-site.

## 3. Memory signals

- [ ] 3.1 Propagate source metadata through roots, shells, wrappers and operators. Test aliases, bindings, both join and set operands and unrelated tables sharing an owner.
- [ ] 3.2 Publish sync and async Array and Set mutations. Extend CRUD and transaction tests for merge, deleteFrom, partial failure, commit coalescing and rollback.
- [ ] 3.3 Document plain array limitations in apps/docs-site and verify the direct-edit example with explicit invalidation.

## 4. Browser cache signals

- [ ] 4.1 Track cached table dependencies and publish after local persistence. Test derived views, failed writes and isolation from sync status.
- [ ] 4.2 Cover pull, reconciliation, replacement, reset and partition changes. Verify with cache tests that a host hint leads to exact delivery only after visible change.
- [ ] 4.3 Document the remote event to auto-sync flow and cross-tab limitations in apps/docs-site. Check the example against the public cache API.

## 5. Integration verification

- [ ] 5.1 Run pnpm build, pnpm typecheck and pnpm check:imports. Verify optional observer code stays outside ordinary read bundles.
- [ ] 5.2 Run pnpm test, pnpm test:browser and npx biome check . and resolve regressions.
- [ ] 5.3 Review apps/docs-site against the exported API and verify the built documentation covers each signal source and its limitations.
