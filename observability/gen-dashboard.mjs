#!/usr/bin/env node
// Generates observability/dashboard.json (Grafana dashboard) for the ITSM API's metrics.
//   node observability/gen-dashboard.mjs
// Queries use a `job` variable whose "All" value is `.*`, so they work whether or not the series carry a
// `job` label (do not filter on service_name: not guaranteed on OTLP metrics in Grafana Cloud).
// Prometheus names follow Grafana's OTLP translation: dots -> underscores, counters get _total, unit s -> _seconds.
// That translation was not confirmed against a live stack: check the real names in Explore if a panel is empty.
import fs from 'node:fs';
import path from 'node:path';

const out = path.join(import.meta.dirname, 'dashboard.json');
const ds = { type: 'prometheus', uid: '${ds}' };
let id = 0;
const panel = (title, x, y, w, h, targets, { type = 'timeseries', unit = 'short', desc = '', min, stack = false } = {}) => ({
  id: ++id, type, title, description: desc, datasource: ds, gridPos: { x, y, w, h },
  targets: targets.map(([expr, legend], i) => ({ refId: String.fromCharCode(65 + i), datasource: ds, expr, legendFormat: legend ?? '' })),
  fieldConfig: {
    defaults: { unit, ...(min !== undefined ? { min } : {}), ...(type === 'timeseries' ? { custom: { lineWidth: 2, fillOpacity: stack ? 40 : 10, stacking: { mode: stack ? 'normal' : 'none' } } } : {}) },
    overrides: [],
  },
  options: type === 'stat'
    ? { reduceOptions: { calcs: ['lastNotNull'] }, colorMode: 'value', graphMode: 'area' }
    : { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } },
});
const row = (title, y) => ({ id: ++id, type: 'row', title, collapsed: false, gridPos: { x: 0, y, w: 24, h: 1 }, panels: [] });

const J = 'job=~"$job"';
const REQ = `http_server_request_duration_seconds_count{${J}}`;
const BUCKET = `http_server_request_duration_seconds_bucket{${J}}`;
const withStatus = (re) => `${REQ.slice(0, -1)},http_response_status_code=~"${re}"}`;
const q = (p, by = '') => `histogram_quantile(${p}, sum by (le${by}) (rate(${BUCKET}[$__rate_interval])))`;
const perMin = (metric, by = '') => `sum${by ? ` by (${by})` : ''} (rate(${metric}{${J}}[$__rate_interval])) * 60`;
const gauge = (metric, by = '') => `sum${by ? ` by (${by})` : ''} (${metric}{${J}})`;

const panels = [
  row('Traffic and latency', 0),
  panel('Requests / sec', 0, 1, 6, 4, [[`sum(rate(${REQ}[$__rate_interval]))`]], { type: 'stat', unit: 'reqps' }),
  panel('5xx error rate', 6, 1, 6, 4, [[`sum(rate(${withStatus('5..')}[$__rate_interval])) / sum(rate(${REQ}[$__rate_interval]))`]], { type: 'stat', unit: 'percentunit' }),
  panel('p95 latency', 12, 1, 6, 4, [[q(0.95)]], { type: 'stat', unit: 's' }),
  panel('Failed logins / min', 18, 1, 6, 4, [[`sum(rate(itsm_auth_logins_total{${J},result="failure"}[$__rate_interval])) * 60`]], { type: 'stat', unit: 'none', desc: 'A sustained rise can mean password guessing against the public site.' }),
  panel('Request rate by route', 0, 5, 12, 8, [[`sum by (http_route) (rate(${REQ}[$__rate_interval]))`, '{{http_route}}']], { unit: 'reqps' }),
  panel('Errors (4xx / 5xx)', 12, 5, 12, 8, [[`sum(rate(${withStatus('5..')}[$__rate_interval]))`, '5xx'], [`sum(rate(${withStatus('4..')}[$__rate_interval]))`, '4xx']], { unit: 'reqps', desc: '5xx = server faults. 4xx = client errors (validation, auth, forbidden).' }),
  panel('p95 latency by route', 0, 13, 12, 8, [[q(0.95, ', http_route'), '{{http_route}}']], { unit: 's' }),
  panel('p50 / p99 latency', 12, 13, 12, 8, [[q(0.5), 'p50'], [q(0.99), 'p99']], { unit: 's' }),

  row('Service desk', 21),
  panel('Open incidents', 0, 22, 6, 4, [[gauge('itsm_incidents_open')]], { type: 'stat', unit: 'none' }),
  panel('Open P1 + P2', 6, 22, 6, 4, [[`sum(itsm_incidents_open{${J},priority=~"1|2"})`]], { type: 'stat', unit: 'none' }),
  panel('Approvals waiting', 12, 22, 6, 4, [[gauge('itsm_approvals_pending')]], { type: 'stat', unit: 'none' }),
  panel('SLA breaches / hour', 18, 22, 6, 4, [[`sum(rate(itsm_sla_breaches_total{${J}}[$__rate_interval])) * 3600`]], { type: 'stat', unit: 'none' }),
  panel('Open incidents by priority', 0, 26, 12, 8, [[gauge('itsm_incidents_open', 'priority'), 'P{{priority}}']], { unit: 'none', min: 0, stack: true, desc: 'The backlog trend. Sampled every export interval.' }),
  panel('Incidents by state', 12, 26, 12, 8, [[gauge('itsm_incidents_by_state', 'state'), '{{state}}']], { unit: 'none', min: 0, stack: true }),
  panel('Records created / min', 0, 34, 12, 8, [[perMin('itsm_tasks_created_total', 'kind'), '{{kind}}']], { unit: 'none' }),
  panel('State changes / min', 12, 34, 12, 8, [[perMin('itsm_tasks_state_changes_total', 'to'), '→ {{to}}']], { unit: 'none' }),

  row('SLA and requests', 42),
  panel('SLA timers by state', 0, 43, 12, 8, [[gauge('itsm_sla_timers', 'state'), '{{state}}']], { unit: 'none', min: 0, stack: true, desc: 'RUNNING, PAUSED (on hold), MET, BREACHED, CANCELLED.' }),
  panel('SLA warnings and breaches / hour', 12, 43, 12, 8, [
    [`sum by (type) (rate(itsm_sla_warnings_total{${J}}[$__rate_interval])) * 3600`, 'warning {{type}}'],
    [`sum by (type) (rate(itsm_sla_breaches_total{${J}}[$__rate_interval])) * 3600`, 'breach {{type}}'],
  ], { unit: 'none' }),
  panel('Approval decisions / hour', 0, 51, 12, 8, [[`sum by (decision) (rate(itsm_approvals_decided_total{${J}}[$__rate_interval])) * 3600`, '{{decision}}']], { unit: 'none' }),
  panel('Request outcomes / hour', 12, 51, 12, 8, [[`sum by (outcome) (rate(itsm_requests_outcomes_total{${J}}[$__rate_interval])) * 3600`, '{{outcome}}']], { unit: 'none' }),

  row('Automation and pipeline health', 59),
  panel('Event backlog (unprocessed)', 0, 60, 6, 4, [[gauge('itsm_outbox_pending')]], { type: 'stat', unit: 'none', desc: 'Should sit near zero. Growth means event handlers are failing or stuck.' }),
  panel('Oldest unprocessed event', 6, 60, 6, 4, [[`max(itsm_outbox_oldest_age_seconds{${J}})`]], { type: 'stat', unit: 's', desc: 'Automation lag: how late rules, SLA and notifications are running.' }),
  panel('Handler failures / hour', 12, 60, 6, 4, [[`sum(rate(itsm_outbox_handler_failures_total{${J}}[$__rate_interval])) * 3600`]], { type: 'stat', unit: 'none' }),
  panel('Rule errors / hour', 18, 60, 6, 4, [[`sum(rate(itsm_rules_executions_total{${J},status="error"}[$__rate_interval])) * 3600`]], { type: 'stat', unit: 'none' }),
  panel('Rule executions / min', 0, 64, 12, 8, [[perMin('itsm_rules_executions_total', 'status'), '{{status}}']], { unit: 'none' }),
  panel('Notifications / min', 12, 64, 12, 8, [[perMin('itsm_notifications_sent_total', 'channel'), '{{channel}}']], { unit: 'none' }),

  row('Runtime', 72),
  panel('Memory', 0, 73, 12, 8, [[`process_memory_rss_bytes{${J}}`, 'RSS'], [`process_memory_heap_used_bytes{${J}}`, 'Heap used']], { unit: 'bytes', min: 0 }),
  panel('Event loop delay p99', 12, 73, 12, 8, [[`nodejs_eventloop_delay_p99_seconds{${J}}`, 'p99']], { unit: 's', min: 0, desc: 'Rising values mean the Node process is overloaded or blocked.' }),
];

const dash = {
  uid: 'snow-itsm-overview', title: 'ITSM Platform Overview', tags: ['generated', 'itsm'], schemaVersion: 39, version: 1,
  time: { from: 'now-1h', to: 'now' }, refresh: '30s', timezone: 'browser',
  templating: {
    list: [
      { name: 'ds', label: 'Data source', type: 'datasource', query: 'prometheus', current: {}, hide: 0 },
      {
        name: 'job', label: 'Service', type: 'query', datasource: ds, includeAll: true, allValue: '.*', multi: false,
        query: { query: 'label_values(http_server_request_duration_seconds_count, job)', refId: 'job' },
        refresh: 2, current: { text: 'All', value: '$__all' }, hide: 0,
      },
    ],
  },
  panels,
};
fs.writeFileSync(out, JSON.stringify(dash, null, 2));
console.log(`Wrote ${out} (${panels.length} panels)`);
