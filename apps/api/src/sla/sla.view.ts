import { Schedule, SlaRec, SlaSpec, slaStatus } from './sla.calc';

type DefLike = {
  targetMinutes: number; warnPct: number; pauseStates: string[]; stopStates: string[];
  schedule?: { timezone: string; windows: unknown } | null;
};

export const specOf = (d: DefLike): SlaSpec => ({
  targetMs: d.targetMinutes * 60_000,
  warnPct: d.warnPct,
  pauseStates: d.pauseStates,
  stopStates: d.stopStates,
  schedule: d.schedule ? ({ timezone: d.schedule.timezone, windows: d.schedule.windows } as Schedule) : null,
});

export const recOf = (s: any): SlaRec => ({
  state: s.state, elapsedMs: s.elapsedMs, lastResumedAt: s.lastResumedAt, warnAt: s.warnAt, breachAt: s.breachAt,
  warnedAt: s.warnedAt, breachedAt: s.breachedAt, stoppedAt: s.stoppedAt,
});

/** API representation of a task's SLA timer, with computed health / remaining time. */
export function toSlaView(s: any, now = new Date()) {
  const spec = specOf(s.slaDef);
  const st = slaStatus(recOf(s), now, spec);
  return {
    id: s.id,
    name: s.slaDef.name,
    type: s.slaDef.type,
    state: s.state,
    targetMinutes: s.slaDef.targetMinutes,
    businessHours: !!s.slaDef.schedule,
    ...st,
    startedAt: s.startedAt,
    warnAt: s.warnAt,
    breachAt: s.breachAt,
    breachedAt: s.breachedAt,
    stoppedAt: s.stoppedAt,
  };
}
