#!/usr/bin/env bash
# Builds both container images, starts them with a throwaway PostgreSQL, and checks the stack really works:
# migrations apply, the API is healthy, nginx serves the web app and proxies /api, and a production-style start
# does NOT create demo accounts. Needs Docker. Used by CI; run it locally with:  bash scripts/docker-smoke.sh
set -euo pipefail
cd "$(dirname "$0")/.."

NET=itsm-smoke-$$
cleanup() { docker rm -f smoke-web api smoke-pg >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "== build images"
docker build -q -f apps/api/Dockerfile -t itsm-api:smoke .
docker build -q -f apps/web/Dockerfile -t itsm-web:smoke .

echo "== start database, API and web"
docker network create "$NET" >/dev/null
docker run -d --name smoke-pg --network "$NET" -e POSTGRES_USER=itsm -e POSTGRES_PASSWORD=itsm -e POSTGRES_DB=itsm postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do docker exec smoke-pg pg_isready -U itsm >/dev/null 2>&1 && break; sleep 1; done
# the container is named "api" because nginx proxies to http://api:3000
docker run -d --name api --network "$NET" \
  -e DATABASE_URL=postgresql://itsm:itsm@smoke-pg:5432/itsm -e DIRECT_URL=postgresql://itsm:itsm@smoke-pg:5432/itsm \
  -e JWT_ACCESS_SECRET=smoke-access -e JWT_REFRESH_SECRET=smoke-refresh itsm-api:smoke >/dev/null
docker run -d --name smoke-web --network "$NET" -p 5174:80 itsm-web:smoke >/dev/null

echo "== wait for the API (through nginx)"
ok=""
for _ in $(seq 1 60); do
  body=$(curl -s -m 3 localhost:5174/api/v1/health || true)
  case "$body" in *'"status":"ok"'*) ok=1; break;; esac
  sleep 2
done
if [ -z "$ok" ]; then echo "API never became healthy"; docker logs api 2>&1 | tail -30; exit 1; fi
echo "health: $body"

fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1 (expected '$3', got '$2')"; fail=1; fi; }
echo "== checks"
check "web app index"                "$(curl -s -m 10 -o /dev/null -w '%{http_code}' localhost:5174/)" 200
check "client-side route falls back" "$(curl -s -m 10 -o /dev/null -w '%{http_code}' localhost:5174/portal/catalog)" 200
check "theme script is served"       "$(curl -s -m 10 -o /dev/null -w '%{http_code}' localhost:5174/theme-init.js)" 200
check "anonymous API call refused"   "$(curl -s -m 10 -o /dev/null -w '%{http_code}' localhost:5174/api/v1/incidents)" 401
check "migrations applied (tables)"  "$(docker exec smoke-pg psql -U itsm -d itsm -tAc "select count(*) from information_schema.tables where table_name in ('User','Task','Approval','RecoveryCode')")" 4
check "no demo accounts created"     "$(docker exec smoke-pg psql -U itsm -d itsm -tAc 'select count(*) from "User"')" 0
check "container runs as non-root"   "$(docker exec api whoami)" node
exit $fail
