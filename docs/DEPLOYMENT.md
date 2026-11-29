# Delivery pipeline: build, deploy, verify

Every push to `main` runs the full pipeline in `.github/workflows/ci.yml`. Pull requests run the checks and the build but
never deploy.

```
 push to main
   ├─ Types, unit and component tests ─┐
   ├─ Secrets and dependency scan      │
   ├─ API end-to-end tests             ├──► all must pass ──► Deploy to Azure ──► Verify the live site
   ├─ Browser tests + accessibility    │      (one at a time)      │                  version, headers,
   ├─ Load test (short)                │                           ▼                  smoke journeys
   ├─ Build release package ───────────┤                  applies migrations,
   └─ Container images (boot test) ────┘                  deploys the SAME zip,
                                                          waits for the new version
```

| Stage | What it does |
|---|---|
| **Build release package** | `scripts/package-release.mjs`: builds web + API, installs production dependencies only, generates the Prisma client for Linux, writes `BUILD_SHA`, zips. Checks the zip is complete and uploads it as the `release-package` artifact (kept 30 days). |
| **Container images** | `scripts/docker-smoke.sh`: builds both images and starts them with a throwaway Postgres. Asserts migrations apply, nginx serves the app and proxies the API, anonymous calls get 401, no demo accounts are created, the container is non-root. |
| **Deploy to Azure** | Main branch only, after every check. Signs in to Azure with **OIDC** (no stored password), optionally applies database migrations, deploys the exact artifact that was tested, then **waits until `/api/v1/health` reports the new commit** (the old container can answer for a while after a deploy, so "healthy" alone proves nothing). Runs one at a time. |
| **Verify the live site** | `scripts/verify-deployment.sh`: right version, strict CSP, HSTS, no framework header, API docs not public, cross-site refresh refused. Then the read-only Playwright smoke journeys. |

## One-time setup

1. **GitHub can deploy to Azure (done).** `scripts/azure-deploy-identity.sh` created the app registration
   `snow-itsm-github-deploy`, trusted *only* for this repository's `production` environment, with the **Website Contributor**
   role on the one web app and nothing else. Its three identifiers (not secrets) are built into the workflows as defaults;
   repository variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` override them if they ever change.
   The script is idempotent: re-run it to repair or to see the IDs again.
2. *(Recommended)* **Approval gate**: Settings > Environments > `production` > Required reviewers. Deploys then wait for a click.
   (Needs repository admin; it is not set up automatically.)
3. *(Optional)* **Automatic migrations**: add the secret `DATABASE_DIRECT_URL` (the non-pooled database URL). Without it, apply
   new migrations yourself before merging (`npm run db:migrate`).
4. *(Optional)* **Authenticated production smoke tests**: secrets `SMOKE_EMAIL` / `SMOKE_PASSWORD` for a dedicated low-privilege
   account. Without them only the public checks run.

To revoke GitHub's access at any time, delete the `snow-itsm-github-deploy` app registration in Entra ID.

## Rolling back

Actions > **Deploy (manual / rollback)** > Run workflow > enter the run id (the number in the URL) of the last good CI run.
It redeploys that run's package, waits for that commit to be live and verifies the site. Packages are kept for 30 days.
Rollback restores *code*, not data: see the next section.

## Database migrations

Migrations run **before** the new code goes live, so for a moment the old code runs against the new schema. Keep migrations
**additive** (new tables, new nullable or defaulted columns). To remove or rename something, do it in two releases: first
stop using it, then drop it. A rollback is then always safe, because older code still works against the newer schema.

## Containers

`docker-compose.yml` runs the API and the web (nginx) containers; add `--profile localdb` for a local Postgres. The API image
applies pending migrations at start and loads demo accounts only when `SEED_DEMO=1` (development only, they have a public
password). The Azure site itself runs the zip package rather than these images.

## Deploying by hand

```bash
node scripts/package-release.mjs                                   # release/snow-itsm.zip
az webapp deploy -n snow-itsm -g snow-itsm-rg --src-path release/snow-itsm.zip --type zip
bash scripts/verify-deployment.sh https://snow-itsm.azurewebsites.net
```
