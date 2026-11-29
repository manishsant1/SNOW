// Throwaway local PostgreSQL 16 (no Docker needed) for tests and CI-parity runs.
//   node scripts/local-db.mjs            -> starts on :54329, prints the URL, stops on Ctrl+C
// Data lives in a temp folder and is deleted on exit, so nothing persists between runs.
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = Number(process.env.LOCAL_DB_PORT ?? 54329);
const dir = mkdtempSync(join(tmpdir(), 'itsm-pg-'));
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'itsm', password: 'itsm', port, persistent: false, initdbFlags: (process.env.LOCAL_DB_INITDB_FLAGS ?? '--encoding=UTF8 --locale=C').split(' ') });

await pg.initialise();
await pg.start();
await pg.createDatabase('itsm');
console.log(`READY postgresql://itsm:itsm@localhost:${port}/itsm`);

const stop = async () => { try { await pg.stop(); } finally { rmSync(dir, { recursive: true, force: true }); process.exit(0); } };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// When started by another script (ci-local.mjs) with STOP_ON_STDIN_CLOSE=1, stop cleanly when its input closes.
if (process.env.STOP_ON_STDIN_CLOSE) { process.stdin.on('end', stop); process.stdin.resume(); }
setInterval(() => {}, 1 << 30);
