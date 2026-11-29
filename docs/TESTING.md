# Testing and CI

Everything here runs against a throwaway database, never your shared Neon database, and needs no secrets
(except the optional production monitor).

## The pipeline

| Workflow | When | Stages |
|---|---|---|
| **CI** (`ci.yml`) | every push to `main`, every pull request | **Types, unit and component tests** and a production build; **secrets scan** (gitleaks) and **dependency audit** of what ships; **API end-to-end tests**; **browser tests + accessibility** (Playwright + axe); **short load test** (k6, with thresholds) |
| **CI** (continued) | pushes to `main` only | **Build** the release package and the container images (and boot them together), **deploy** to Azure, then **verify** the live site; see [DEPLOYMENT.md](DEPLOYMENT.md) |
| **CodeQL** (`codeql.yml`) | push to `main`, pull requests, weekly | static security analysis of the TypeScript |
| **Nightly** (`nightly.yml`) | 02:17 UTC daily | **API fuzzing** (Schemathesis); **OWASP ZAP** web and API scans; **medium load test**; browser tests on **Firefox and WebKit**; **Trivy** vulnerability scan of the repo and API image |
| **Soak** (`soak.yml`) | Sundays 03:43 UTC, or on demand with a duration | steady load for 30 min+ with a **memory-growth check** |
| **Production monitor** (`synthetic.yml`) | every 30 min | read-only smoke journeys + latency probe against the live site |
| **Dependabot** (`dependabot.yml`) | weekly | grouped update PRs for npm, GitHub Actions and Docker |

Reports (Playwright HTML + traces, ZAP, Schemathesis, k6 summaries) are uploaded as run artifacts.

## What each test layer covers

- **Unit** (`apps/api/src/**/*.spec.ts`, 82 with the web components): SLA maths, business hours and time zones, timer state machine, rule conditions,
  form validation, approval/fulfillment planning, template rendering, TOTP against the RFC 4226/6238 test vectors, secret encryption.
- **Component** (`apps/web/src/**/*.test.tsx`, Vitest): dynamic form (conditional fields, errors, accessibility attributes),
  SLA badges and ranking, the client-side condition evaluator.
- **API end-to-end** (`apps/api/test`, 57): login and permissions, incident lifecycle, SLA/rules/notifications, catalog and
  approvals, input hardening (regressions for crashes found by fuzzing), multi-factor authentication (replay, lockout, token confusion, recovery codes, enforcement, admin reset) and authentication hardening (account lockout, rate limit, password policy, instant revocation, devices, security headers, cross-site checks).
- **Browser** (`e2e/tests`): sign-in and access control, the incident story across three roles, ordering/approving/fulfilling a
  request, rejection and cancellation, admin pages, dark mode, keyboard navigation, saved views, notifications, and
  **accessibility** (axe, WCAG 2.0/2.1 A and AA) on every main screen in light and dark mode.
- **Performance** (`perf`): `smoke.js` (read-only, safe anywhere) and `load.js` with profiles `ci`, `nightly` and `soak`. Besides
  latency and error rate it measures **automation latency**: how long until a new ticket is routed and its caller notified.
- **Fuzzing**: Schemathesis generates thousands of requests from the OpenAPI document and fails on any HTTP 5xx.

## Run it locally

```bash
npm install
npx playwright install chromium                 # once
node scripts/ci-local.mjs                         # everything, on a fresh throwaway PostgreSQL
node scripts/ci-local.mjs unit api                # just some stages: types, unit, api, build, ui, perf, fuzz
```

`perf` needs [k6](https://k6.io/docs/get-started/installation/) (`K6_BIN=path` if not on PATH) and `fuzz` needs
Schemathesis (`pip install schemathesis`, then `ST_BIN=path/to/st`); each is skipped when missing.

Individual pieces:

```bash
npm run db:local                      # a throwaway PostgreSQL 16 on :54329 (prints the URL)
npm run test:unit                     # API unit + web component tests
npm run test:api                      # API e2e (needs DATABASE_URL pointing at a migrated, seeded database)
npm run build:serve && npm run test:ui    # build the single-origin app, then Playwright (uses :3300)
npm run test:a11y                     # accessibility only
k6 run perf/smoke.js                  # read-only; BASE_URL=... to point elsewhere
ALLOW_WRITES=1 PROFILE=ci k6 run perf/load.js   # creates data: throwaway databases only
```

**Never point the write-enabled tests at a shared or production database.** `ALLOW_WRITES` defaults to off for that reason;
the browser tests' teardown deletes what they created, but only for a database they can reach directly.

## Repository settings to configure

- Nothing is required for CI to run. **Settings > Code security**: enable Dependabot alerts and CodeQL results.
- Optional, for the production monitor: variable `PROD_URL` and secrets `SMOKE_EMAIL` / `SMOKE_PASSWORD` (a dedicated
  read-only account; it defaults to the public demo agent).
- Recommended: branch protection on `main` requiring the CI jobs to pass.

## Known limits

- The demo accounts and their shared password are public on the live site; the monitor uses one unless you set secrets.
- Gitleaks, ZAP, Trivy and the Docker image build are only exercised by GitHub (they need containers); the workflows were linted
  with `actionlint` and every other stage was run locally.
- The dependency gate audits what ships. Dev-tool findings (the Prisma CLI's config loader, test runners) and two moderate React
  Router advisories are tracked by Dependabot but do not fail the build.
- The load numbers from CI runners and from a laptop are for regression detection, not capacity planning: the live site is one
  small instance far from its database. Capacity tests need a staging environment sized like production.
