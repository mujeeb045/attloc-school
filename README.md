# Attloc

School management for small and mid-sized private schools in India: records, fees and the
student ledger, attendance, notices, and a parent and teacher Android app.

This repository holds the minimum marketable product (MMP), launching on web and Android on
29 Jun 2027. Requirements, design and the plan live in the project's design documents.

## Layout

| Path              | What it is                                                          |
| ----------------- | ------------------------------------------------------------------- |
| `apps/api`        | Fastify API (Node 22, TypeScript)                                   |
| `apps/worker`     | Background jobs on pg-boss (reminders, alerts, messages)            |
| `apps/web`        | React + Vite web app for the school office, teachers and parents    |
| `apps/mobile`     | Expo React Native Android app for parents and staff                 |
| `packages/db`     | Drizzle schema, SQL migrations, tenant-scoped database access       |
| `packages/shared` | Code used everywhere: money in paise, ids, validation schemas (Zod) |

## Getting started

Needs Node 22 (see `.nvmrc`), pnpm 10 (`corepack enable`) and PostgreSQL 16
(`docker compose up -d` starts one).

```sh
pnpm install
pnpm build                 # builds packages/shared and packages/db
cp .env.example .env       # local values only
set -a; . ./.env; set +a
pnpm db:migrate            # as the schema owner
pnpm db:dev-users          # local login users for the two runtime roles
pnpm dev:api               # http://localhost:3000/health
pnpm dev:web               # http://localhost:5173
```

Checks (the same ones CI runs): `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`.
Database tests need a local Postgres superuser; set `TEST_DATABASE_ADMIN_URL` if yours is not
`postgres://postgres:postgres@localhost:5432/postgres`.

## Rules every change follows

- **Tenancy.** Every school-owned table has `school_id`, the `tenant_isolation` and
  `platform_access` policies (use `tenantPolicies()`), and composite foreign keys on
  `(school_id, parent_id)`. A test fails if any table with `school_id` lacks row-level security.
- **Database roles.** The API serves school requests as a member of `attloc_app` and always
  through `withSchool(db, { schoolId }, tx => ...)`, which sets `app.school_id` for one
  transaction. Cross-school work (Super Admin, sign-in lookups, jobs) uses `attloc_platform`.
  Neither role owns tables or has `DELETE` unless a migration grants it to one table.
- **Money** is whole paise in `bigint`/safe integers (`₹12,000 = 1200000`). Use
  `parseRupees` and `formatRupees` from `@attloc/shared`; never floats.
- **Records are archived, not deleted.** Money and audit rows are append-only; mistakes are
  fixed with reversing entries.
- **Ids** are UUID v7 from `newId()`. **Times** are `timestamptz` in UTC, shown in IST.
- **Migrations**: change `packages/db/src/schema`, run `pnpm db:generate`, commit the SQL.
  Grants and roles go in custom migrations (`drizzle-kit generate --custom`).
- **No personal data in logs**: mobiles, PINs and Aadhaar are redacted by the API logger.
