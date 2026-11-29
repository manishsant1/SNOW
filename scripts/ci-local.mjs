// Runs the CI pipeline on your machine against a fresh, throwaway PostgreSQL (no Docker, no cloud database).
//   node scripts/ci-local.mjs                 all stages
//   node scripts/ci-local.mjs unit api ui     only the named stages
// Stages: types, unit, api, build, ui, perf (+ fuzz when Schemathesis is installed: set ST_BIN=path/to/st)
// Optional: K6_BIN=path/to/k6   ST_BIN=path/to/st
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const PORT = 54329;
const URL = `postgresql://itsm:itsm@localhost:${PORT}/itsm`;
const env = { ...process.env, DATABASE_URL: URL, DIRECT_URL: URL, JWT_ACCESS_SECRET: 'ci-access', JWT_REFRESH_SECRET: 'ci-refresh', CI: '' };
env.OTEL_EXPORTER_OTLP_ENDPOINT = ''; // never export metrics from tests (an empty value stops dotenv re-reading it from apps/api/.env)
env.WEB_ORIGIN = ''; // tests must not depend on values in a developer's local .env

const wanted = new Set(process.argv.slice(2));
const want = (s) => wanted.size === 0 || wanted.has(s);
const results = [];

function run(label, cmd, cwd = '.', extraEnv = {}) {
  const t = Date.now();
  console.log(`\n━━ ${label}`);
  const r = spawnSync(cmd, { cwd, env: { ...env, ...extraEnv }, stdio: 'inherit', shell: true });
  results.push({ label, ok: r.status === 0, secs: ((Date.now() - t) / 1000).toFixed(0) });
  return r.status === 0;
}

const needsDb = ['api', 'ui', 'perf', 'fuzz'].some(want);
let db;
if (needsDb) {
  console.log('Starting a throwaway PostgreSQL...');
  db = spawn('node', ['scripts/local-db.mjs'], { env: { ...env, STOP_ON_STDIN_CLOSE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    db.stdout.on('data', (d) => d.toString().includes('READY') && resolve());
    db.on('exit', () => reject(new Error('database exited')));
    setTimeout(() => reject(new Error('database did not start in 90s')), 90_000);
  });
  spawnSync('npx prisma generate', { cwd: 'apps/api', env, shell: true, stdio: 'ignore' }); // may fail harmlessly if a dev server holds the engine (Windows)
  run('database: migrate', 'npx prisma migrate deploy', 'apps/api');
  run('database: seed', 'npx prisma db seed', 'apps/api');
}

try {
  if (want('types')) {
    run('types: api', 'npx tsc --noEmit -p apps/api');
    run('types: web', 'npx tsc --noEmit -p apps/web');
  }
  if (want('unit')) {
    run('unit: api (SLA, rules, forms, workflow)', 'npm test -w apps/api');
    run('unit: web components', 'npm test -w apps/web');
  }
  if (want('api')) run('api e2e', 'npm run test:e2e -w apps/api');
  if (want('ui') || want('perf') || want('fuzz') || want('build')) run('build (single-origin layout)', 'node scripts/build-serve.mjs');
  if (want('ui')) run('browser tests + accessibility', 'npm test -w e2e');

  if (want('perf') || want('fuzz')) {
    const app = spawn('node', ['apps/api/dist/main'], { env: { ...env, PORT: '3300', NODE_ENV: 'production', AUTH_RATE_LIMIT: '100000', ENABLE_API_DOCS: '1' }, stdio: 'ignore' });
    for (let i = 0; i < 40; i++) {
      try { if ((await fetch('http://localhost:3300/api/v1/health')).ok) break; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 1500));
    }
    try {
      const k6 = process.env.K6_BIN ?? 'k6';
      if (want('perf')) {
        if (spawnSync(`"${k6}" version`, { shell: true, stdio: 'ignore' }).status !== 0) console.log('\n(skipping perf: k6 not found; set K6_BIN)');
        else {
          run('perf: smoke (read-only)', `"${k6}" run --quiet perf/smoke.js`);
          run('perf: load (ci profile)', `"${k6}" run --quiet perf/load.js`, '.', { ALLOW_WRITES: '1', PROFILE: 'ci' });
        }
      }
      if (want('fuzz') && process.env.ST_BIN && existsSync(process.env.ST_BIN)) {
        const login = await fetch('http://localhost:3300/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.test', password: 'Passw0rd!' }) });
        const token = (await login.json()).accessToken;
        run('api fuzzing (Schemathesis)', `"${process.env.ST_BIN}" run http://localhost:3300/api/docs-json --url http://localhost:3300 -H "Authorization: Bearer ${token}" --checks not_a_server_error --max-examples 20 --exclude-path-regex "^/api/v1/(auth|users/\\{id\\})" --exclude-method DELETE`, '.', { MSYS_NO_PATHCONV: '1' });
      }
    } finally {
      app.kill();
    }
  }
} finally {
  if (db) { db.stdin.end(); await new Promise((r) => { db.on('exit', r); setTimeout(r, 15_000); }); } // lets the database stop and delete its data folder
}

console.log('\n━━ summary');
for (const r of results) console.log(`${r.ok ? '✔' : '✘'} ${r.label.padEnd(44)} ${r.secs}s`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
