// Dependency audit of what actually ships:
//   - the API's runtime `dependencies` (what the Azure/Docker package installs), and
//   - the web app's `dependencies` (bundled into the JavaScript sent to browsers).
// Build and test tooling (prisma CLI, jest, vite, playwright...) is deliberately not gated: it never runs in
// production. It is still covered by Dependabot. Fails on HIGH or CRITICAL; set AUDIT_LEVEL to change.
//   node scripts/audit-shipped.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const level = process.env.AUDIT_LEVEL ?? 'high';
let failed = false;

for (const app of ['apps/api', 'apps/web']) {
  const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'audit-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'audit', version: '1.0.0', private: true, dependencies: pkg.dependencies }));
    const opts = { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32' };
    spawnSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], opts);
    const r = spawnSync('npm', ['audit', `--audit-level=${level}`], opts);
    const summary = (r.stdout + r.stderr).split('\n').filter((l) => /vulnerabilit/i.test(l)).pop() ?? '(no summary)';
    console.log(`${app}: ${r.status === 0 ? 'OK' : 'FAIL'}: ${summary.trim()}`);
    if (r.status !== 0) { failed = true; console.log(r.stdout); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
