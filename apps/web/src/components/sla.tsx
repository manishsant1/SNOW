import { SlaHealth, SlaView } from '../types';

export function fmtDuration(ms: number): string {
  const abs = Math.abs(ms);
  const m = Math.round(abs / 60000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  const parts = d ? [`${d}d`, h ? `${h}h` : ''] : h ? [`${h}h`, mm ? `${mm}m` : ''] : [`${mm}m`];
  return parts.filter(Boolean).join(' ') || '0m';
}

const STYLE: Record<SlaHealth, string> = {
  on_track: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  warning: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  breached: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200',
  paused: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200',
  met: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  cancelled: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
};
const LABEL: Record<SlaHealth, string> = { on_track: 'On track', warning: 'At risk', breached: 'Breached', paused: 'Paused', met: 'Met', cancelled: 'Cancelled' };
const ICON: Record<SlaHealth, string> = { on_track: '●', warning: '▲', breached: '✖', paused: '⏸', met: '✔', cancelled: '–' };
const RANK: Record<SlaHealth, number> = { breached: 0, warning: 1, on_track: 2, paused: 3, met: 4, cancelled: 5 };

/** The most urgent timer of a ticket (what the list shows). */
export function worstSla(slas?: SlaView[]): SlaView | undefined {
  return [...(slas ?? [])].filter((s) => s.health !== 'cancelled').sort((a, b) => RANK[a.health] - RANK[b.health] || a.remainingMs - b.remainingMs)[0];
}

/** Label + icon, never colour alone. */
export function SlaBadge({ sla }: { sla?: SlaView }) {
  if (!sla) return <span className="text-muted">—</span>;
  const extra = sla.health === 'breached' ? ` · ${fmtDuration(sla.remainingMs)} over` : sla.health === 'on_track' || sla.health === 'warning' ? ` · ${fmtDuration(sla.remainingMs)} left` : '';
  return (
    <span title={sla.name} className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${STYLE[sla.health]}`}>
      <span aria-hidden>{ICON[sla.health]}</span>{LABEL[sla.health]}{extra}
    </span>
  );
}

export function SlaPanel({ slas }: { slas: SlaView[] }) {
  if (!slas.length) return null;
  const bar: Record<SlaHealth, string> = { on_track: 'bg-green-600', warning: 'bg-amber-500', breached: 'bg-red-600', paused: 'bg-slate-400', met: 'bg-slate-400', cancelled: 'bg-slate-300' };
  return (
    <section aria-label="SLAs" className="rounded-lg border border-border bg-surface p-3">
      <h2 className="mb-2 text-sm font-medium">Service levels</h2>
      <ul className="space-y-3">
        {slas.map((s) => (
          <li key={s.id}>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span>{s.name}{s.businessHours && <span className="text-muted"> · business hours</span>}</span>
              <SlaBadge sla={s} />
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded bg-bg" role="progressbar" aria-label={`${s.name} elapsed`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.max(0, s.percent))}>
              <div className={`h-full ${bar[s.health]}`} style={{ width: `${Math.min(100, Math.max(0, s.percent))}%` }} />
            </div>
            <p className="mt-0.5 text-xs text-muted">
              {fmtDuration(s.consumedMs)} of {fmtDuration(s.targetMinutes * 60000)} used
              {s.state === 'PAUSED' && ' · clock stopped while on hold'}
              {s.breachAt && s.health !== 'breached' && ` · breaches ${new Date(s.breachAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
