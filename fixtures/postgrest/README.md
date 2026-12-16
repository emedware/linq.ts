# PostgREST live fixture

Pinned PostgreSQL 16 + PostgREST v13.0.0 for `@linq.ts/postgrest` live tests
(skipped unless `POSTGREST_URL` is set):

```bash
docker compose -f fixtures/postgrest/docker-compose.yml up -d
POSTGREST_URL=http://127.0.0.1:3000 pnpm --filter @linq.ts/postgrest test
# or just the live file:
POSTGREST_URL=http://127.0.0.1:3000 pnpm exec mocha --grep "live"
docker compose -f fixtures/postgrest/docker-compose.yml down -v
```

The server row cap (`PGRST_MAX_ROWS=2`) is deliberately below the provider's
default page size, so live reads must traverse multiple range pages.
