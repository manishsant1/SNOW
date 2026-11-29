/**
 * Pure SLA maths. No I/O, no clock access: every function takes `now` explicitly so it is
 * deterministic and unit-testable.
 */
export type SlaStateName = 'RUNNING' | 'PAUSED' | 'MET' | 'BREACHED' | 'CANCELLED';

export interface Window { days: number[]; start: string; end: string } // 0 = Sunday … 6 = Saturday; local HH:MM
export interface Schedule { timezone: string; windows: Window[] }

const MIN = 60_000;
const DAY_GUARD = 3650;

// ───────── time-zone helpers ─────────
const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    dtfCache.set(tz, f);
  }
  return f;
}
function tzOffsetMs(utcMs: number, tz: string): number {
  const p = Object.fromEntries(dtf(tz).formatToParts(new Date(utcMs)).map((x) => [x.type, +x.value]));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}
/** Wall-clock time in `tz` -> UTC epoch ms (handles DST by re-checking the offset). */
function zonedToUtc(y: number, m: number, d: number, hh: number, mm: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz);
  return t;
}
function localDate(ms: number, tz: string) {
  const p = Object.fromEntries(dtf(tz).formatToParts(new Date(ms)).map((x) => [x.type, +x.value]));
  return { y: p.year, m: p.month, d: p.day };
}
const nextDay = ({ y, m, d }: { y: number; m: number; d: number }) => {
  const t = new Date(Date.UTC(y, m - 1, d + 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const dow = ({ y, m, d }: { y: number; m: number; d: number }) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return { h, m }; };

/** Working intervals [startMs, endMs) for one local calendar day, sorted. */
function dayIntervals(day: { y: number; m: number; d: number }, s: Schedule): [number, number][] {
  const wd = dow(day);
  return s.windows
    .filter((w) => w.days.includes(wd))
    .map((w): [number, number] => {
      const a = hm(w.start), b = hm(w.end);
      return [zonedToUtc(day.y, day.m, day.d, a.h, a.m, s.timezone), zonedToUtc(day.y, day.m, day.d, b.h, b.m, s.timezone)];
    })
    .sort((x, y) => x[0] - y[0]);
}

/** Working milliseconds between two instants. `schedule` null/undefined means 24x7. */
export function businessMsBetween(from: Date, to: Date, schedule?: Schedule | null): number {
  const a = +from, b = +to;
  if (b <= a) return 0;
  if (!schedule) return b - a;
  let total = 0;
  let day = localDate(a, schedule.timezone);
  const lastDay = localDate(b, schedule.timezone);
  for (let i = 0; i < DAY_GUARD; i++) {
    for (const [s, e] of dayIntervals(day, schedule)) total += Math.max(0, Math.min(e, b) - Math.max(s, a));
    if (day.y === lastDay.y && day.m === lastDay.m && day.d === lastDay.d) break;
    day = nextDay(day);
  }
  return total;
}

/** The instant at which `ms` of working time will have elapsed after `from`. */
export function addBusinessMs(from: Date, ms: number, schedule?: Schedule | null): Date {
  if (!schedule) return new Date(+from + ms);
  if (ms <= 0) return from;
  let remaining = ms;
  let day = localDate(+from, schedule.timezone);
  for (let i = 0; i < DAY_GUARD; i++) {
    for (const [s, e] of dayIntervals(day, schedule)) {
      const start = Math.max(s, +from);
      if (e <= start) continue;
      const avail = e - start;
      if (remaining <= avail) return new Date(start + remaining);
      remaining -= avail;
    }
    day = nextDay(day);
  }
  return new Date(+from + 3650 * 86400_000); // schedule with no working time: effectively never
}

// ───────── timer state machine ─────────
export interface SlaRec {
  state: SlaStateName;
  elapsedMs: number;
  lastResumedAt: Date | null;
  warnAt: Date | null;
  breachAt: Date | null;
  warnedAt: Date | null;
  breachedAt: Date | null;
  stoppedAt: Date | null;
}
export interface SlaSpec {
  targetMs: number;
  warnPct: number;
  pauseStates: string[];
  stopStates: string[];
  schedule?: Schedule | null;
}

export const targetMs = (minutes: number) => minutes * MIN;

export function consumedMs(r: SlaRec, now: Date, spec: SlaSpec): number {
  return r.elapsedMs + (r.lastResumedAt ? businessMsBetween(r.lastResumedAt, now, spec.schedule) : 0);
}

/** Fill warnAt / breachAt for a running timer (and clear them otherwise). */
export function withTimers(r: SlaRec, now: Date, spec: SlaSpec): SlaRec {
  if (r.state !== 'RUNNING') return { ...r, warnAt: null, breachAt: null };
  const used = consumedMs(r, now, spec);
  const warnLeft = (spec.targetMs * spec.warnPct) / 100 - used;
  return {
    ...r,
    warnAt: r.warnedAt ? null : addBusinessMs(now, Math.max(0, warnLeft), spec.schedule),
    breachAt: r.breachedAt ? null : addBusinessMs(now, Math.max(0, spec.targetMs - used), spec.schedule),
  };
}

export function newRec(startedAt: Date): SlaRec {
  return { state: 'RUNNING', elapsedMs: 0, lastResumedAt: startedAt, warnAt: null, breachAt: null, warnedAt: null, breachedAt: null, stoppedAt: null };
}

/**
 * Apply a task state to a timer.
 *  - stop states finish the timer (MET, or BREACHED if over target)
 *  - pause states freeze it; leaving them resumes it
 *  - a MET timer resumes if the task is reopened; a BREACHED/CANCELLED one never does
 */
export function onTaskState(r: SlaRec, taskState: string, now: Date, spec: SlaSpec): SlaRec {
  const stop = spec.stopStates.includes(taskState);
  const pause = spec.pauseStates.includes(taskState);

  if (r.state === 'CANCELLED' || (r.state === 'BREACHED' && r.stoppedAt)) return r;

  if (r.state === 'MET') {
    if (stop) return r;
    return withTimers({ ...r, state: pause ? 'PAUSED' : 'RUNNING', lastResumedAt: pause ? null : now, stoppedAt: null }, now, spec);
  }

  if (stop) {
    // A cancelled ticket owes nobody an SLA.
    if (taskState === 'Cancelled') return { ...r, state: 'CANCELLED', elapsedMs: consumedMs(r, now, spec), lastResumedAt: null, stoppedAt: now, warnAt: null, breachAt: null };
    const used = consumedMs(r, now, spec);
    const late = used > spec.targetMs || !!r.breachedAt;
    return { ...r, state: late ? 'BREACHED' : 'MET', elapsedMs: used, lastResumedAt: null, stoppedAt: now, warnAt: null, breachAt: null, breachedAt: r.breachedAt ?? (late ? now : null) };
  }
  if (r.state === 'BREACHED') return r; // breached while the task is still open: stays breached
  if (pause) {
    if (r.state === 'RUNNING') return withTimers({ ...r, state: 'PAUSED', elapsedMs: consumedMs(r, now, spec), lastResumedAt: null }, now, spec);
    return r;
  }
  if (r.state === 'PAUSED') return withTimers({ ...r, state: 'RUNNING', lastResumedAt: now }, now, spec);
  return r;
}

export type Due = 'warn' | 'breach' | null;
/** What (if anything) is due for a running timer at `now`. Breach takes precedence over warning. */
export function dueAction(r: SlaRec, now: Date): Due {
  if (r.state !== 'RUNNING') return null;
  if (r.breachAt && r.breachAt <= now && !r.breachedAt) return 'breach';
  if (r.warnAt && r.warnAt <= now && !r.warnedAt) return 'warn';
  return null;
}

export type SlaHealth = 'on_track' | 'warning' | 'breached' | 'paused' | 'met' | 'cancelled';
export interface SlaStatus { health: SlaHealth; consumedMs: number; remainingMs: number; percent: number }

/** Presentation view of a timer. */
export function slaStatus(r: SlaRec, now: Date, spec: SlaSpec): SlaStatus {
  const used = r.state === 'RUNNING' ? consumedMs(r, now, spec) : r.elapsedMs + (r.lastResumedAt ? businessMsBetween(r.lastResumedAt, now, spec.schedule) : 0);
  const percent = Math.round((used / spec.targetMs) * 100);
  const remainingMs = spec.targetMs - used;
  let health: SlaHealth;
  if (r.state === 'CANCELLED') health = 'cancelled';
  else if (r.state === 'MET') health = 'met';
  else if (r.state === 'BREACHED' || used > spec.targetMs) health = 'breached';
  else if (r.state === 'PAUSED') health = 'paused';
  else health = percent >= spec.warnPct ? 'warning' : 'on_track';
  return { health, consumedMs: used, remainingMs, percent };
}

// ───────── definition matching ─────────
export interface SlaCondition { priority?: number[]; category?: string[] }
export function matchesCondition(c: SlaCondition | null | undefined, task: { priority: number; category: string | null }): boolean {
  if (!c) return true;
  if (c.priority?.length && !c.priority.includes(task.priority)) return false;
  if (c.category?.length && !(task.category && c.category.includes(task.category))) return false;
  return true;
}
