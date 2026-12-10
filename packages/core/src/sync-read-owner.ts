// A read-only compiled query must not load the writable store just for provenance.
// Normal sync API imports register their store before application queries run.
export const syncReadOwner: { current?: object } = {}
