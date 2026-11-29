import {
  addBusinessMs, businessMsBetween, dueAction, matchesCondition, newRec, onTaskState, Schedule, slaStatus, SlaSpec, withTimers,
} from './sla.calc';

const H = 3600_000;
const at = (s: string) => new Date(s);
const OFFICE: Schedule = { timezone: 'UTC', windows: [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }] };
// 2026-03-02 is a Monday
const MON = '2026-03-02', FRI = '2026-03-06', SAT = '2026-03-07', MON2 = '2026-03-09';

const spec = (over: Partial<SlaSpec> = {}): SlaSpec => ({
  targetMs: 4 * H, warnPct: 75, pauseStates: ['On Hold'], stopStates: ['Resolved', 'Closed', 'Cancelled'], schedule: null, ...over,
});

describe('businessMsBetween', () => {
  it('is wall-clock time for 24x7', () => {
    expect(businessMsBetween(at('2026-03-02T00:00Z'), at('2026-03-03T00:00Z'), null)).toBe(24 * H);
  });
  it('counts only working hours inside a day', () => {
    expect(businessMsBetween(at(`${MON}T09:00Z`), at(`${MON}T11:30Z`), OFFICE)).toBe(2.5 * H);
  });
  it('clips to the window edges', () => {
    expect(businessMsBetween(at(`${MON}T06:00Z`), at(`${MON}T20:00Z`), OFFICE)).toBe(10 * H);
  });
  it('skips nights and weekends', () => {
    expect(businessMsBetween(at(`${FRI}T17:00Z`), at(`${MON2}T09:00Z`), OFFICE)).toBe(2 * H);
  });
  it('is zero entirely outside working time', () => {
    expect(businessMsBetween(at(`${SAT}T10:00Z`), at(`${SAT}T16:00Z`), OFFICE)).toBe(0);
  });
  it('is zero for an inverted range', () => {
    expect(businessMsBetween(at(`${MON}T12:00Z`), at(`${MON}T10:00Z`), OFFICE)).toBe(0);
  });
  it('respects the schedule time zone and DST', () => {
    const ny: Schedule = { timezone: 'America/New_York', windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' }] };
    // 09:00-17:00 EST (UTC-5) = 14:00Z-22:00Z on 2 Mar; EDT (UTC-4) = 13:00Z-21:00Z on 9 Mar (after the 8 Mar change)
    expect(businessMsBetween(at(`${MON}T00:00Z`), at(`${MON}T23:59Z`), ny)).toBe(8 * H);
    expect(businessMsBetween(at(`${MON}T13:00Z`), at(`${MON}T14:00Z`), ny)).toBe(0);
    expect(businessMsBetween(at(`${MON2}T13:00Z`), at(`${MON2}T14:00Z`), ny)).toBe(1 * H);
    expect(businessMsBetween(at(`${MON2}T00:00Z`), at(`${MON2}T23:59Z`), ny)).toBe(8 * H);
  });
});

describe('addBusinessMs', () => {
  it('adds wall-clock time for 24x7', () => {
    expect(+addBusinessMs(at(`${MON}T10:00Z`), 5 * H, null)).toBe(+at(`${MON}T15:00Z`));
  });
  it('rolls over the end of the working day', () => {
    expect(+addBusinessMs(at(`${MON}T17:00Z`), 2 * H, OFFICE)).toBe(+at('2026-03-03T09:00Z'));
  });
  it('rolls over the weekend', () => {
    expect(+addBusinessMs(at(`${FRI}T17:00Z`), 2 * H, OFFICE)).toBe(+at(`${MON2}T09:00Z`));
  });
  it('starts counting at the next opening when begun out of hours', () => {
    expect(+addBusinessMs(at(`${SAT}T12:00Z`), 1 * H, OFFICE)).toBe(+at(`${MON2}T09:00Z`));
  });
  it('is the inverse of businessMsBetween', () => {
    const from = at(`${FRI}T15:20Z`);
    const to = addBusinessMs(from, 13 * H, OFFICE);
    expect(businessMsBetween(from, to, OFFICE)).toBe(13 * H);
  });
});

describe('timer state machine', () => {
  const s = spec();
  const start = at(`${MON}T09:00Z`);
  const run = () => withTimers(newRec(start), start, s);

  it('computes warn and breach instants when started', () => {
    const r = run();
    expect(+r.warnAt!).toBe(+at(`${MON}T12:00Z`)); // 75% of 4h = 3h
    expect(+r.breachAt!).toBe(+at(`${MON}T13:00Z`));
  });

  it('reports warn, then breach, as time passes', () => {
    const r = run();
    expect(dueAction(r, at(`${MON}T11:59Z`))).toBeNull();
    expect(dueAction(r, at(`${MON}T12:00Z`))).toBe('warn');
    expect(dueAction(r, at(`${MON}T13:30Z`))).toBe('breach'); // breach wins when both are due
    expect(dueAction({ ...r, warnedAt: at(`${MON}T12:00Z`) }, at(`${MON}T12:30Z`))).toBeNull();
  });

  it('pauses on hold: time on hold does not count, breach moves out', () => {
    const paused = onTaskState(run(), 'On Hold', at(`${MON}T10:00Z`), s);
    expect(paused.state).toBe('PAUSED');
    expect(paused.elapsedMs).toBe(1 * H);
    expect(paused.breachAt).toBeNull();
    expect(dueAction(paused, at(`${MON}T23:00Z`))).toBeNull();

    const resumed = onTaskState(paused, 'In Progress', at(`${MON}T15:00Z`), s);
    expect(resumed.state).toBe('RUNNING');
    expect(+resumed.breachAt!).toBe(+at(`${MON}T18:00Z`)); // 3h left from 15:00
    expect(slaStatus(resumed, at(`${MON}T15:00Z`), s).consumedMs).toBe(1 * H);
  });

  it('ignores repeated pause or resume', () => {
    const p = onTaskState(run(), 'On Hold', at(`${MON}T10:00Z`), s);
    expect(onTaskState(p, 'On Hold', at(`${MON}T11:00Z`), s)).toEqual(p);
    const r = run();
    expect(onTaskState(r, 'In Progress', at(`${MON}T10:00Z`), s)).toEqual(r);
  });

  it('is MET when resolved in time, BREACHED when late', () => {
    expect(onTaskState(run(), 'Resolved', at(`${MON}T12:00Z`), s).state).toBe('MET');
    const late = onTaskState(run(), 'Resolved', at(`${MON}T14:00Z`), s);
    expect(late.state).toBe('BREACHED');
    expect(late.breachedAt).not.toBeNull();
  });

  it('stays BREACHED once the tick flagged it, even if resolved quickly after', () => {
    const flagged = { ...run(), state: 'BREACHED' as const, breachedAt: at(`${MON}T13:00Z`) };
    const done = onTaskState(flagged, 'Resolved', at(`${MON}T13:01Z`), s);
    expect(done.state).toBe('BREACHED');
    expect(done.stoppedAt).not.toBeNull();
  });

  it('a MET timer resumes when the task is reopened; a BREACHED one does not', () => {
    const met = onTaskState(run(), 'Resolved', at(`${MON}T10:00Z`), s);
    const reopened = onTaskState(met, 'In Progress', at(`${MON}T11:00Z`), s);
    expect(reopened.state).toBe('RUNNING');
    expect(reopened.elapsedMs).toBe(1 * H);
    expect(+reopened.breachAt!).toBe(+at(`${MON}T14:00Z`));

    const breached = onTaskState(run(), 'Resolved', at(`${MON}T14:00Z`), s);
    expect(onTaskState(breached, 'In Progress', at(`${MON}T15:00Z`), s).state).toBe('BREACHED');
  });

  it('honours the business-hours schedule', () => {
    const office = spec({ schedule: OFFICE, targetMs: 4 * H });
    const begin = at(`${FRI}T16:00Z`);
    const r = withTimers(newRec(begin), begin, office);
    expect(+r.breachAt!).toBe(+at(`${MON2}T10:00Z`)); // 2h Friday + 2h Monday
  });

  it('supports response-style timers that stop when work starts', () => {
    const resp = spec({ targetMs: 0.25 * H, pauseStates: [], stopStates: ['In Progress', 'On Hold', 'Resolved', 'Closed', 'Cancelled'] });
    const r = withTimers(newRec(start), start, resp);
    expect(onTaskState(r, 'In Progress', at(`${MON}T09:10Z`), resp).state).toBe('MET');
    expect(onTaskState(r, 'In Progress', at(`${MON}T09:20Z`), resp).state).toBe('BREACHED');
  });

  it('cancelling the ticket cancels the timer instead of breaching it', () => {
    const c = onTaskState(run(), 'Cancelled', at(`${MON}T20:00Z`), s);
    expect(c.state).toBe('CANCELLED');
    expect(c.breachedAt).toBeNull();
    expect(c.breachAt).toBeNull();
  });

  it('never revives a cancelled timer', () => {
    const c = { ...run(), state: 'CANCELLED' as const };
    expect(onTaskState(c, 'In Progress', at(`${MON}T10:00Z`), s)).toBe(c);
  });
});

describe('slaStatus', () => {
  const s = spec();
  const start = at(`${MON}T09:00Z`);
  const r = withTimers(newRec(start), start, s);
  it('classifies health', () => {
    expect(slaStatus(r, at(`${MON}T10:00Z`), s)).toMatchObject({ health: 'on_track', percent: 25, remainingMs: 3 * H });
    expect(slaStatus(r, at(`${MON}T12:30Z`), s).health).toBe('warning');
    expect(slaStatus(r, at(`${MON}T14:00Z`), s)).toMatchObject({ health: 'breached', remainingMs: -1 * H });
    expect(slaStatus(onTaskState(r, 'On Hold', at(`${MON}T10:00Z`), s), at(`${MON}T20:00Z`), s).health).toBe('paused');
    expect(slaStatus(onTaskState(r, 'Resolved', at(`${MON}T10:00Z`), s), at(`${MON}T20:00Z`), s).health).toBe('met');
  });
});

describe('matchesCondition', () => {
  it('matches on priority and category', () => {
    expect(matchesCondition({}, { priority: 3, category: null })).toBe(true);
    expect(matchesCondition({ priority: [1, 2] }, { priority: 2, category: 'x' })).toBe(true);
    expect(matchesCondition({ priority: [1, 2] }, { priority: 3, category: 'x' })).toBe(false);
    expect(matchesCondition({ category: ['Network'] }, { priority: 1, category: null })).toBe(false);
    expect(matchesCondition({ priority: [1], category: ['Network'] }, { priority: 1, category: 'Network' })).toBe(true);
  });
});
