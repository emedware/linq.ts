# OpenSpec Archive Gate

Whenever the user asks to archive an OpenSpec change (or before running `openspec archive`), you MUST complete these steps in order and STOP if any check fails:

1. **Code & Spec Review:** Review `git status` and `git diff` against the change's `proposal.md`, `specs/`, and `tasks.md`. If the implementation is incomplete or flawed, list the issues and DO NOT archive. If other changes had been brought along the ones of the specs, just ignore it.
2. **Tests & Biome:** Execute the test suite and Biome check in the terminal (e.g., `npm test` and `npx biome check .`). Do NOT proceed if Biome reports any lint or formatting errors.
3. **Docs Site Sync:** Check `apps/docs-site` and update any pages affected by the change. Re-run Biome after editing docs.
4. **Archive:** Only after steps 1–3 pass with zero errors, run `openspec archive <change-name>`.