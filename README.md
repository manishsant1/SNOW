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
