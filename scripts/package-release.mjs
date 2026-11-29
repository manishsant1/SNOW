// Builds the deployable release package: a zip that Azure App Service (or any Node 22 host) can run as-is.
//   node scripts/package-release.mjs [--out release/snow-itsm.zip]     BUILD_SHA=<commit> (defaults to git HEAD)
//
// Contents: dist/ (API), public/ (web app, served by the API), prisma/ (schema + migrations), production node_modules
// with the Prisma client generated for the host platform AND debian-openssl-3.0.x (Azure's Linux), package.json, BUILD_SHA.
// Used by CI (build job) and for manual deploys: the same recipe everywhere.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const out = resolve(args[args.indexOf('--out') + 1] ?? 'release/snow-itsm.zip');
const win = process.platform === 'win32';
const sh = (cmd, cwd, env = {}) => {
  const r = spawnSync(cmd, { cwd, shell: true, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) { console.error(`failed: ${cmd}`); process.exit(r.status ?? 1); }
};
const sha = process.env.BUILD_SHA ?? (spawnSync('git rev-parse HEAD', { shell: true, encoding: 'utf8' }).stdout.trim() || 'dev');

console.log(`\n== build (web + API), version ${sha.slice(0, 7)}`);
sh('node scripts/build-serve.mjs', '.');

console.log('\n== assemble');
const stage = mkdtempSync(join(tmpdir(), 'itsm-release-'));
try {
  cpSync('apps/api/dist', join(stage, 'dist'), { recursive: true });
  cpSync('apps/web/dist', join(stage, 'public'), { recursive: true });
  mkdirSync(join(stage, 'prisma'));
  cpSync('apps/api/prisma/schema.prisma', join(stage, 'prisma/schema.prisma'));
  cpSync('apps/api/prisma/migrations', join(stage, 'prisma/migrations'), { recursive: true });
  const api = JSON.parse(readFileSync('apps/api/package.json', 'utf8'));
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name: 'snow-itsm', version: api.version, private: true, main: 'dist/main.js', scripts: { start: 'node dist/main' }, engines: { node: '>=22' }, dependencies: api.dependencies,
  }, null, 2));
  writeFileSync(join(stage, 'BUILD_SHA'), sha + '\n');

  console.log('\n== production dependencies + Prisma client');
  sh('npm install --omit=dev --ignore-scripts --no-audit --no-fund', stage);
  const prismaCli = resolve('node_modules/prisma/build/index.js');
  sh(`node "${prismaCli}" generate --schema prisma/schema.prisma`, stage, { DATABASE_URL: 'postgresql://x:y@localhost/x', DIRECT_URL: 'postgresql://x:y@localhost/x' });
  // the Windows engine is dead weight in a Linux package
  const eng = join(stage, 'node_modules/.prisma/client');
  for (const f of existsSync(eng) ? readdirSync(eng) : []) if (/windows/i.test(f)) rmSync(join(eng, f), { force: true });
  if (!readdirSync(eng).some((f) => f.includes('debian-openssl-3.0.x'))) { console.error('the Linux (debian-openssl-3.0.x) Prisma engine is missing from the package'); process.exit(1); }

  console.log('\n== zip');
  mkdirSync(dirname(out), { recursive: true });
  rmSync(out, { force: true });
  const items = ['dist', 'public', 'prisma', 'node_modules', 'package.json', 'package-lock.json', 'BUILD_SHA'].filter((f) => existsSync(join(stage, f)));
  // Windows: bsdtar writes real zips (Git Bash's GNU tar silently writes a plain tar named .zip). Elsewhere: zip.
  const r = win
    ? spawnSync('C:\\Windows\\System32\\tar.exe', ['-a', '-c', '-f', out, ...items], { cwd: stage, stdio: 'inherit' })
    : spawnSync('zip', ['-qr', out, ...items], { cwd: stage, stdio: 'inherit' });
  if (r.status !== 0) { console.error('zip failed'); process.exit(1); }
  const head = readFileSync(out).subarray(0, 4);
  if (!(head[0] === 0x50 && head[1] === 0x4b)) { console.error('output is not a zip (missing PK header)'); process.exit(1); }
  console.log(`\nrelease package: ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB), version ${sha}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
