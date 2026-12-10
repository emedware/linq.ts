// Transparent-join-across entry: `@linq.ts/core/join-across` (Tasks 2.2/3.1).
//
// Importing this module once (any file in the app) installs the cross-source
// runner behind the module-level seam — the (retired) monolithic precedent
// (`sideEffects: false` + bare side-effect import keeps the default bundle
// runner-free: this entry is never re-exported from `index`/`provide`).
//
// The ONLY public export is `configureJoinAcross` (plus its policy types):
// transparent `join()` is the only execution path. Resolver composition lives
// in `./join-install` (internal, no subpath); the runner itself
// (`joinAcross*`), the seam and the install/reset hooks stay module-internal.
import './join-install'

export type { JoinAcrossPolicy, JoinAcrossRequest } from './join-spec'
export { configureJoinAcross } from './join-spec'
