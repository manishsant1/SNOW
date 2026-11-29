# Observability (Grafana Cloud, OpenTelemetry metrics)

The API pushes OpenTelemetry metrics straight to Grafana Cloud over OTLP/HTTP (no agent). It is **off** unless
`OTEL_EXPORTER_OTLP_ENDPOINT` is set (and always off under `NODE_ENV=test`), so dev and CI need no account.

## What is measured
- **HTTP**: `http.server.request.duration` histogram by method, route *pattern* and status (never raw URLs or ids).
- **Service desk** (from domain events and DB gauges): records created, state changes, comments, open incidents by
  priority/state, SLA warnings/breaches and timers by state, approvals decided/pending, request outcomes.
- **Automation health**: unprocessed event backlog and oldest-event age, handler failures, rule executions by status,
  notifications by channel, logins by result (failed-login spikes).
- **Runtime**: RSS, heap used, event-loop delay p99.

Labels are low-cardinality on purpose (state, priority, kind, channel); never add user ids, emails or ticket numbers.
Code: `apps/api/src/telemetry/`. Add a counter anywhere with `counter('itsm.name', 'help').add(1, { label })`.

## Connect
1. In Grafana Cloud: Connections > OpenTelemetry (OTLP): note the endpoint and instance ID, generate a token (`metrics:write`).
2. Put them in `apps/api/.env` (git-ignored) as in `.env.example`, or use the skill helper
   `set-grafana-env.mjs`, which writes the `OTEL_*` lines without printing the token.
3. Azure: add the same `OTEL_*` values as App Service app settings.
4. Import `observability/dashboard.json` (Dashboards > New > Import). Regenerate it with `node observability/gen-dashboard.mjs`.
5. Check in Explore: `http_server_request_duration_seconds_count`, `itsm_incidents_open`.
Set `OTEL_LOG_LEVEL=error` to see export failures (the SDK is silent otherwise).
