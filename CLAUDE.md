# Notes for Claude

Read README.md "Rules every change follows" before changing code. Work follows the WBS order in
the project plan (1.4.1 setup, 1.4.2 login, 1.4.3 students, 1.4.4 fees, 1.4.5 attendance, ...).

- Run `pnpm build` once after install: other packages import the built `@attloc/shared`.
- Database tests start a fresh `attloc_test` database each run (`packages/db/test/global-setup.ts`).
  Locally: `service postgresql start` if Postgres is not running.
- Any new table with `school_id` must use `tenantPolicies()`; the RLS coverage test enforces it.
- `apps/mobile` is Expo: read `apps/mobile/AGENTS.md` and use `npx expo install` for native packages.
- Browser tests: `cd apps/e2e && pnpm e2e` (Playwright; builds `attloc_e2e_test`, starts the API
  on :3000 and the web app on :5173 itself, so stop local dev servers first). Sign-in codes are
  read from `apps/e2e/.api.log`.
