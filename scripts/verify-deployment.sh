#!/usr/bin/env bash
# Checks a deployed site from the outside: right version, healthy, and the security posture we promise.
#   bash scripts/verify-deployment.sh https://snow-itsm.azurewebsites.net [expected-commit-sha]
# Exits non-zero on any failure. Read-only: it creates nothing.
set -uo pipefail
SITE="${1:?usage: verify-deployment.sh <site-url> [expected-sha]}"; SITE="${SITE%/}"
SHA="${2:-}"
fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; else echo "  FAIL $1 (expected '$3', got '$2')"; fail=1; fi; }
has()   { if echo "$2" | grep -qiE "$3"; then echo "  ok   $1"; else echo "  FAIL $1 (not found: $3)"; fail=1; fi; }

echo "== $SITE"
body=$(curl -s -m 20 "$SITE/api/v1/health")
has "health answers ok" "$body" '"status":"ok"'
[ -n "$SHA" ] && has "running the commit just deployed" "$body" "\"version\":\"$SHA\""

headers=$(curl -s -m 20 -D - -o /dev/null "$SITE/api/v1/health" | tr -d '\r')
has "strict content policy"        "$headers" "content-security-policy:.*script-src 'self'"
has "HTTPS enforced (HSTS)"        "$headers" "strict-transport-security:"
has "no MIME sniffing"             "$headers" "x-content-type-options: nosniff"
has "framing refused"              "$headers" "frame-ancestors 'none'"
if echo "$headers" | grep -qi "^x-powered-by"; then echo "  FAIL framework header exposed"; fail=1; else echo "  ok   framework header hidden"; fi

check "web app loads"                  "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$SITE/")" 200
check "client-side route works"        "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$SITE/portal/catalog")" 200
check "anonymous API call refused"     "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$SITE/api/v1/incidents")" 401
check "API docs are not public"        "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$SITE/api/docs-json")" 404
check "cross-site refresh is refused"  "$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' "$SITE/api/v1/auth/refresh")" 403
exit $fail
