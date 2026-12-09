

- When using "verb"al linq (`from(mySet).where(...)...`) - `from` has to be imported manually from '@linq.ts/core/sync'
- When joining or something, when a function accept a queryable - it should *always* accept also an enumerable
- When a queryable | enumerable is expected, it is wrapped run-time with a from - by the sync one if we are in sync runtime, by the async one in the async runtime (or indeed any other provider -> all async)
- when compiling lq, __from will wrap *always*, the function `from` will take care not to double-wrap