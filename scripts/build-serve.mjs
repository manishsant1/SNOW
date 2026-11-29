// Builds the web app and API and places the web build where the API serves it (apps/api/public),
// i.e. the same single-origin layout as production. Used by CI and by local browser/perf tests.
import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';

const run = (cmd, cwd) => {
  const r = spawnSync(cmd, { cwd, stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run('npx vite build', 'apps/web');
run('npx nest build', 'apps/api');
rmSync('apps/api/public', { recursive: true, force: true });
cpSync('apps/web/dist', 'apps/api/public', { recursive: true });
console.log('built: apps/api/dist + apps/api/public');
