// Fails if the app's memory kept growing during a soak test.
//   node perf/check-memory.mjs rss.csv [max-growth-percent]
// rss.csv lines are "unix-seconds,rss-kilobytes". The first 20% of samples (warm-up) is ignored; the
// remaining samples are split into a first and a last third and their averages compared. A healthy
// service plateaus; a leak keeps climbing.
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const maxGrowth = Number(process.argv[3] ?? process.env.MAX_MEMORY_GROWTH_PERCENT ?? 40);
if (!file) { console.error('usage: node check-memory.mjs rss.csv [max-growth-percent]'); process.exit(2); }

const rss = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => Number(l.split(',')[1])).filter((n) => Number.isFinite(n) && n > 0);
if (rss.length < 12) { console.log(`only ${rss.length} samples: too short to judge memory growth, skipping`); process.exit(0); }

const steady = rss.slice(Math.floor(rss.length * 0.2));
const third = Math.floor(steady.length / 3);
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const early = avg(steady.slice(0, third));
const late = avg(steady.slice(-third));
const growth = ((late - early) / early) * 100;
const mb = (kb) => (kb / 1024).toFixed(0);

console.log(`samples: ${rss.length}; steady-state average ${mb(early)} MB -> ${mb(late)} MB (${growth >= 0 ? '+' : ''}${growth.toFixed(1)}%, limit +${maxGrowth}%); peak ${mb(Math.max(...rss))} MB`);
if (growth > maxGrowth) {
  console.error(`FAIL: memory grew ${growth.toFixed(1)}% during steady load. Possible leak.`);
  process.exit(1);
}
console.log('OK: memory is stable');
