# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

ServiceNow-style ITSM platform: incidents, SLA engine, automation rules, notifications, service catalog with approvals.
npm-workspaces monorepo: `apps/api` (NestJS + Prisma/PostgreSQL), `apps/web` (React/Vite/Tailwind/TanStack Query),
`e2e` (Playwright), plus `perf` (k6), `observability` (Grafana dashboard), `scripts`. (`packages/shared` is an empty placeholder.)
Live: https://snow-itsm.azurewebsites.net. Roadmap not yet built: knowledge base, CMDB, problem/change management, reports dashboards.

## Commands

```bash
npm install                      # npm 12 blocks install scripts: `npm install-scripts approve prisma @prisma/engines` if Prisma fails
npm run dev:api                  # Nest watch on :3000 (Swagger at /api/docs)
npm run dev:web                  # Vite on :5173, proxies /api -> :3000
npm run db:migrate / db:seed     # prisma migrate dev / seed (idempotent upserts)
npx tsc --noEmit -p apps/api     # type-check (same for apps/web); there is no linter

npm run test:unit                # API jest unit specs (src/**/*.spec.ts) + web vitest
npx jest src/sla                 # one unit spec (run in apps/api); add -t "name" for one test
npm run test:e2e -w apps/api     # API e2e (test/*.e2e-spec.ts, --runInBand)
npx jest --config test/jest-e2e.json --runInBand incident     # one e2e file (run in apps/api)
npm run build:serve && npm run test:ui     # production-style build (API serves web) + Playwright on :3300
npx playwright test auth         # one browser spec (run in e2e); `npm run test:a11y` for axe only
k6 run perf/smoke.js             # read-only; load: ALLOW_WRITES=1 PROFILE=ci k6 run perf/load.js
node scripts/ci-local.mjs [types unit api build ui perf fuzz]   # whole CI pipeline locally on a fresh DB
node scripts/package-release.mjs # release/snow-itsm.zip: the deployable package (CI builds and deploys this exact artifact)
bash scripts/docker-smoke.sh     # build both images and boot them with a throwaway Postgres (needs Docker)
bash scripts/verify-deployment.sh <url> [sha]   # read-only check of a deployed site
```

**Database safety.** `apps/api/.env` points at the shared Neon database. API e2e, browser, k6 and fuzz runs write data, so run
them against a throwaway DB: `npm run db:local` (embedded PostgreSQL 16 on :54329, no Docker), then migrate + seed it and export
`DATABASE_URL`/`DIRECT_URL` (`scripts/ci-local.mjs` does all of this). Neon needs both URLs: pooled `DATABASE_URL` and non-pooler
`DIRECT_URL` (migrations). Demo accounts are `*@example.test` with password `Passw0rd!` (admin@, manager@, agent.desk@, user1-3@).

## Architecture

**Task table inheritance.** One `Task` table holds every record kind (`INCIDENT, REQUEST, REQUEST_ITEM, CATALOG_TASK`; problem/change
are reserved in the enum). Kind-specific fields live in 1:1 extension tables (`IncidentExt`, `RequestExt`, `RequestItemExt`,
`FulfillmentExt`). Numbers come from the `Sequence` table; allowed state moves, required fields and minimum role live in the
`StateTransition` table (data, not code). `TasksService` is generic over `kind` (its DTOs are incident-shaped); `scope(actor)` is the
single source of row visibility (end user: own; agent: their groups' queues + own assignments; manager/admin: all).
Writes use optimistic concurrency (`version`) and write the audit row in the same transaction.

**Transactional outbox event bus** (`events/event-bus.ts`). Services `enqueue(tx, type, payload)` inside the DB transaction;
a dispatcher claims rows, runs handlers, retries up to 5 times (at-least-once, so **handlers must be idempotent**). Consumers register
with `bus.on()`: `RulesEngine`, `SlaService`, `CatalogNotifier`, `MetricsService`. Event types: `task.created|updated|state_changed|
commented`, `sla.warning|breached`, `approval.requested|decided`, `ritm.state_changed`, `catalog_task.opened`. Anything that
reacts to a change is asynchronous: in tests use `app.get(EventBus).flush()` or poll; never assert once right after a write.

**Rules engine** (`rules/`). Rules are DB rows (`Rule`: trigger, JSON condition tree, JSON action list), evaluated by the pure
`rules.evaluate.ts`. Actions that change tickets go through `TasksService.systemUpdate` (audited as `rule_update`, emits
`task.updated` with `depth+1`; the engine stops at depth 3). `RuleExecution` has a unique `(ruleId, eventId)` so a redelivered event
never repeats a rule's side effects. Default routing, notification and escalation rules are seeded in `prisma/seed-automation.ts`
(seeds use `upsert ... update: {}` so admin edits survive re-seeding).

**SLA engine** (`sla/`). `sla.calc.ts` is pure (business-hours maths, DST-aware, timer state machine; takes `now` explicitly).
`SlaService` attaches timers on `task.created`, pauses/stops on state changes, re-matches on priority/category change, polls every 15 s
to raise warning/breach events, and backfills timers for tickets that predate it on boot.

**Service catalog** (`catalog/`). `CatalogItem` stores three JSON documents: `formSchema` (validated server-side by `form.ts`; fields can
be conditional via `visibleWhen`, which reuses the rule condition syntax), `approvalPolicy` (sequential steps: requester's manager /
group / user, optionally conditional), `fulfillmentTemplate` (tasks grouped in stages; all of stage N close before N+1 opens). Submitting
creates a REQ plus one RITM. `CatalogService.advance()` is the idempotent orchestrator, called after submit, every approval decision and
every task close; `workflow.ts` holds the pure planners.

**Auth/RBAC.** Global `JwtAuthGuard` + `RolesGuard`; `@Public()` and `@MinRole('AGENT'|...)` decorators. Access JWT lives 15 min. Refresh tokens rotate with reuse detection (httpOnly cookie, path `/api/v1/auth`).

**MFA (TOTP)** (`auth/totp.ts` pure, `mfa.service.ts`). `POST /auth/login` returns `{mfaRequired, mfaToken}` instead of a session when the account has MFA; `POST /auth/mfa/verify` completes it. The `mfaToken` is signed with `JWT_ACCESS_SECRET`+`:mfa`, so it can never pass the access guard. Codes are single-use (`mfaLastStep`), 5 failures lock the second step for 5 min, secrets are AES-GCM encrypted at rest, recovery codes are stored hashed. `MFA_REQUIRED_ROLES` (read per call) forces enrolment at sign-in and blocks refreshing old sessions. In tests, reset `mfaLastStep` via Prisma instead of waiting 30 s for a new code.

**Session security.** Access tokens carry only identity + `tv` (token version); `JwtAuthGuard` reads role, active flag, group ids and `mustChangePassword` from `UserStateService` (10 s cache, invalidated on change), so deactivation, role/group changes, password change/reset and admin MFA reset apply on the next request (`revokeAll()` bumps `tokenVersion` and revokes refresh tokens). `mustChangePassword` blocks every route except those marked `@AllowPendingPasswordChange()`. Sign-in is protected by a per-IP in-memory rate limit (`AUTH_RATE_LIMIT`; the test harnesses raise it, off under `NODE_ENV=test`) and a per-account lockout (5 failures, 15 min). Password rules live in `auth/password.ts`. `DISABLE_DEMO_LOGINS=1` makes production refuse `@example.test` accounts; `prisma/create-owner.ts` creates a real admin. Helmet CSP forbids inline scripts (the theme initialiser is `apps/web/public/theme-init.js`); API docs are off in production unless `ENABLE_API_DOCS=1`.

**Users are created only by admins** (`POST /users`, `/users/bulk`, `PUT /users/:id/groups`; UI in `pages/AdminUsers.tsx`); there is no sign-up route and a test asserts it. Without a `password` the server generates a temporary one (returned once) and sets `mustChangePassword`.

**Frontend.** `App.tsx` has two route trees: `/portal/*` (end users) and `/workspace/*` (agent+; admin pages gated by role).
`api.ts` attaches the in-memory access token and silently refreshes once on 401. List filters live in the URL query string.
`DynamicForm` renders catalog forms (client-side `lib/cond.ts` mirrors the server condition evaluator).

**Telemetry.** `telemetry/telemetry.ts` must be imported after `dotenv/config` and before the app (`main.ts` does). Metrics export to
Grafana Cloud only if `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and never under `NODE_ENV=test`. Keep metric labels low-cardinality (no ids or
ticket numbers). Regenerate the dashboard with `node observability/gen-dashboard.mjs`.

**Delivery pipeline.** `.github/workflows/ci.yml`: checks -> build (release zip artifact) + container smoke -> deploy (main only, OIDC login, optional migrations, waits until `/api/v1/health` reports the new `BUILD_SHA`) -> verify (headers + read-only smoke). `deploy.yml` redeploys any earlier run's package (rollback). Deploy needs repo variables `AZURE_CLIENT_ID/TENANT_ID/SUBSCRIPTION_ID` (created by `scripts/azure-deploy-identity.sh`); until they exist the pipeline builds and verifies but skips deploying. Migrations must stay additive (old code runs against the new schema during a deploy).

**Production layout.** One Azure App Service: the API serves the built web app from `apps/api/public` (`build:serve` copies it there), so the
browser sees a single origin. The Prisma schema targets `debian-openssl-3.0.x` for Azure. The deployment recipe, resource names and app
settings are in `README.md`; CI/test layers and workflows are in `docs/TESTING.md`.

## Gotchas

- Windows: `prisma generate` fails with EPERM while a dev API holds the engine DLL; stop it first. Git Bash rewrites args starting with `/`
  (use `MSYS_NO_PATHCONV=1`) and bash `/tmp` is not Node's `C:\tmp`. Large mixed-quote heredocs break, so write files with the editor tool.
- API e2e tests clean up by title prefix or tracked ids; Playwright teardown deletes records created by the reserved test user `user3@`.
- The Azure CLI fails TLS verification when antivirus HTTPS scanning is on; do not bypass it by trusting the scanner's root.
- `npm audit` is gated on what ships (`scripts/audit-shipped.mjs`), not the whole workspace (Prisma CLI dev tooling has advisories).
