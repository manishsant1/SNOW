# ITSM Platform

ServiceNow-inspired service management platform. Built in phases; see the plan in the project discussion.

**Status:** Phase 4 complete (service catalog, dynamic forms, approvals, fulfillment tasks).

## Run locally (no Docker)

```bash
npm install
cp .env.example apps/api/.env      # then fill in DATABASE_URL / DIRECT_URL
npm run db:migrate                 # prisma migrate dev
npm run db:seed
npm run dev:api                    # http://localhost:3000  (Swagger: /api/docs)
npm run dev:web                    # http://localhost:5173
```

Neon note: `DATABASE_URL` is the pooled host (`-pooler`), `DIRECT_URL` is the same host without `-pooler`
(Prisma migrations need the direct connection).

## Run with Docker

```bash
cp .env.example .env
docker compose up --build                      # external DB (Neon)
docker compose --profile localdb up --build    # + local Postgres (point .env at db:5432)
```

## Demo accounts (password `Passw0rd!`)

| Role | Email |
|---|---|
| Admin | admin@example.test |
| Manager | manager@example.test |
| Agent (Service Desk) | agent.desk@example.test |
| Agent (Network / DB / Apps) | agent.net@ / agent.db@ / agent.app@example.test |
| End user | user1@example.test, user2@, user3@ |

## Tests

```bash
npm run test -w apps/api                 # unit
npm run test:e2e -w apps/api             # e2e (uses the configured database)
```

## Azure deployment

Live at **https://snow-itsm.azurewebsites.net** (App Service on Linux, B1, West US 2; resource group `snow-itsm-rg`,
plan `snow-itsm-plan`). One process: the NestJS API also serves the built web app from `public/`.
It uses the same Neon database as local development.

Deployments are automated: every push to `main` that passes all checks is built, deployed and verified by the CI pipeline
(see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), including rollback). To deploy by hand from a machine logged in with `az login`:

```bash
node scripts/package-release.mjs                    # builds release/snow-itsm.zip (same recipe CI uses)
az webapp deploy -n snow-itsm -g snow-itsm-rg --src-path release/snow-itsm.zip --type zip
bash scripts/verify-deployment.sh https://snow-itsm.azurewebsites.net
```

App settings (set once, values not stored in the repo): `NODE_ENV`, `DATABASE_URL`, `DIRECT_URL`,
`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `MFA_ENCRYPTION_KEY`, `WEB_ORIGIN` (plus the optional `OTEL_*` Grafana settings). Startup command: `node dist/main`. Database migrations are
applied separately with `npm run db:migrate` (the app does not migrate on start).

## Two-step verification (MFA)

Any user can turn on authenticator-app (TOTP) verification under **Security** in the header: scan a QR code, confirm a code, and save the
10 one-time recovery codes. Admins can reset a locked-out user on the Users page. To make it mandatory for some roles, set
`MFA_REQUIRED_ROLES=ADMIN,MANAGER` (they are asked to enrol at their next sign-in; old password-only sessions stop refreshing).
Set `MFA_ENCRYPTION_KEY` in production to encrypt authenticator secrets with a key of your own.

## Account security

- **Passwords:** at least 12 characters, no common words, not your name or email. Change yours under **Security**; that signs every other device out.
- **Sign-in protection:** per-address rate limit, account lockout after 5 wrong passwords (15 minutes), and the same answer for unknown emails and wrong passwords.
- **Instant revocation:** deactivating a user, changing a role, group or password, or resetting MFA takes effect on the very next request.
- **Signed-in devices:** see and sign out devices under **Security**. Admins can issue a temporary password from the Users page (forces a change at next sign-in).
- **Headers:** strict Content Security Policy, HSTS, no framing; API docs are off in production unless `ENABLE_API_DOCS=1`.
- **Production without demo accounts:** set `DISABLE_DEMO_LOGINS=1`, then create a real administrator:
  `OWNER_EMAIL=you@yourcompany.com OWNER_NAME="Your Name" npm run create-owner -w apps/api` (prints a temporary password once; add `MFA_REQUIRED_ROLES=ADMIN` to require MFA).

## Adding people

Nobody can register themselves: every account, administrators included, is added inside the app by an administrator
(**Workspace > Users**).

- **Add a person**: name, email (Gmail, Microsoft or any address), role, optional groups. The app generates a strong temporary
  password and shows it **once**; give it to them privately. They must choose their own at first sign-in.
- **Add several**: paste one person per line (`email, name`, optionally `, role, department`), straight from a spreadsheet. Good rows are added,
  bad rows are explained, and the temporary passwords can be copied or downloaded as a CSV.
- **Edit**: change role, department and groups, deactivate or reactivate, reset a password or two-step verification.
- **First administrator**: created once, outside the app, with `OWNER_EMAIL=... OWNER_NAME="..." npm run create-owner -w apps/api`.
  Administrators can then add other administrators in the app. Switch the public demo accounts off in production with `DISABLE_DEMO_LOGINS=1`.
