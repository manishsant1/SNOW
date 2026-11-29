// OpenTelemetry metrics, pushed straight to Grafana Cloud over OTLP/HTTP (no agent).
// Enabled only when OTEL_EXPORTER_OTLP_ENDPOINT is set; otherwise every instrument is a harmless
// no-op, so local development, CI and the tests need no Grafana account.
// The exporter reads the standard OTEL_EXPORTER_OTLP_* variables (endpoint, headers, protocol).
//
// IMPORTANT: import this after `dotenv/config` and before the app so the env vars are loaded.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DiagConsoleLogger, DiagLogLevel, diag, metrics } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';

const SERVICE = 'snow-itsm';
// Never export from the test runner: tests must not push data to a real Grafana stack.
export const telemetryEnabled = Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT) && process.env.NODE_ENV !== 'test';
let provider: MeterProvider | null = null;

// The SDK swallows export errors by default. Set OTEL_LOG_LEVEL=error (or debug) to see them.
const logLevel = (DiagLogLevel as unknown as Record<string, DiagLogLevel>)[(process.env.OTEL_LOG_LEVEL ?? '').toUpperCase()];
if (logLevel !== undefined) diag.setLogger(new DiagConsoleLogger(), logLevel);

if (telemetryEnabled) {
  // Keep the interval >= 10s: the SDK clamps the export timeout to the interval, and a short interval
  // makes exports time out before Grafana Cloud answers.
  const interval = Math.max(10_000, Number(process.env.OTEL_METRIC_EXPORT_INTERVAL ?? 30_000));
  provider = new MeterProvider({
    resource: resourceFromAttributes({
      'service.name': process.env.OTEL_SERVICE_NAME || SERVICE,
      'deployment.environment.name': process.env.NODE_ENV || 'development',
    }),
    readers: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: interval })],
  });
  metrics.setGlobalMeterProvider(provider);
  console.log('Telemetry: exporting metrics to', process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
}

export const meter = metrics.getMeter(SERVICE);

/**
 * Create a domain counter, e.g. `const x = counter('itsm.things', 'Things'); x.add(1, { kind: 'a' })`.
 * Labels must be low-cardinality (a state or priority, never a user id, email, ticket number or raw URL).
 */
export const counter = (name: string, description = '') => meter.createCounter(name, { description });

export const httpDuration = meter.createHistogram('http.server.request.duration', {
  description: 'Duration of HTTP requests',
  unit: 's',
  advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] },
});

// ── process health ──
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
meter.createObservableGauge('nodejs.eventloop.delay.p99', { unit: 's', description: 'Event loop delay, p99' }).addCallback((r) => {
  r.observe(loopDelay.percentile(99) / 1e9);
  loopDelay.reset();
});
meter.createObservableGauge('process.memory.rss', { unit: 'By', description: 'Resident set size' }).addCallback((r) => r.observe(process.memoryUsage().rss));
meter.createObservableGauge('process.memory.heap_used', { unit: 'By', description: 'V8 heap in use' }).addCallback((r) => r.observe(process.memoryUsage().heapUsed));

/**
 * Express middleware (works under Nest). Register it before everything else so every request is counted.
 * The route label is the route PATTERN ("/api/v1/incidents/:id"), never the raw URL, to keep label
 * cardinality low. Unmatched /api paths collapse to "/api/*"; the web app's files are "static".
 */
export function httpMetrics(req: any, res: any, next: () => void) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    const route = req.route ? `${req.baseUrl ?? ''}${req.route.path}` : req.originalUrl.startsWith('/api') ? '/api/*' : 'static';
    httpDuration.record(seconds, {
      'http.request.method': req.method,
      'http.route': route,
      'http.response.status_code': res.statusCode,
    });
  });
  next();
}

// Flush the last batch of metrics before the process exits.
export async function shutdownTelemetry() {
  await provider?.shutdown().catch((err: Error) => console.error('Telemetry shutdown failed:', err.message));
}
