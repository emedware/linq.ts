# @linq.ts/mongodb changelog

## 0.1.2 (unreleased)

- Implemented Core 0.1.2’s sequence interface. MongoDB queries reject `append`, `prepend`, `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk` and `zip` immediately, without issuing a database request.
- Client-side row queries support those operations and `reverse` through Core’s async memory adapter. These operations run over fetched rows and do not add aggregation pipeline stages.
- Requires `@linq.ts/core` `^0.1.2` for the new sequence methods. Later 0.1.x patches are accepted automatically.
