import { ReactNode, SelectHTMLAttributes, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { ActivityItem, FIELD_LABEL, Meta, PRIORITY_LABEL } from '../types';

export const inputCls = 'w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-sm disabled:opacity-60';
export const btnCls = 'rounded-md border border-border bg-surface px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50';
export const primaryBtn = 'rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-brand-fg hover:opacity-90 disabled:opacity-50';

const PRIO_STYLE: Record<number, string> = {
  1: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200 border-red-300 dark:border-red-800',
  2: 'bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200 border-orange-300 dark:border-orange-800',
  3: 'bg-yellow-100 text-yellow-900 dark:bg-yellow-950 dark:text-yellow-200 border-yellow-300 dark:border-yellow-800',
  4: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-600',
};
const STATE_STYLE: Record<string, string> = {
  New: 'bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200',
  'In Progress': 'bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200',
  'On Hold': 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  Resolved: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  Closed: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200',
  Cancelled: 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
};

export const PriorityBadge = ({ p }: { p: number }) => (
  <span className={`inline-block whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium ${PRIO_STYLE[p] ?? PRIO_STYLE[4]}`}>
    P{p} · {PRIORITY_LABEL[p]}
  </span>
);
export const StateBadge = ({ s }: { s: string }) => (
  <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATE_STYLE[s] ?? ''}`}>{s}</span>
);

export const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export function timeAgo(iso: string) {
  const s = Math.max(1, Math.round((Date.now() - +new Date(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export const useMeta = () =>
  useQuery<Meta>({ queryKey: ['incident-meta'], queryFn: () => api('/incidents/meta'), staleTime: 5 * 60_000 });

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Select({ children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...p} className={`${inputCls} ${p.className ?? ''}`}>{children}</select>;
}

export const ErrorMsg = ({ error }: { error: unknown }) =>
  error ? <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-danger dark:border-red-800 dark:bg-red-950">{(error as Error).message}</p> : null;

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmt(v) : String(v));

export function Timeline({ items, names }: { items: ActivityItem[]; names?: Record<string, string> }) {
  if (!items.length) return <p className="text-sm text-muted">No activity yet.</p>;
  return (
    <ol className="space-y-3">
      {items.map((a) => (
        <li key={a.id} className="flex gap-3">
          <div aria-hidden className="mt-1 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-bg text-xs font-semibold text-muted border border-border">
            {(a.actor?.name ?? '?').split(' ').map((w) => w[0]).slice(0, 2).join('')}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-muted">
              <strong className="text-fg">{a.actor?.name ?? 'System'}</strong>{' '}
              {a.type === 'work_note' && <span className="rounded bg-amber-100 px-1 text-amber-900 dark:bg-amber-950 dark:text-amber-200">work note · internal</span>}
              {a.type === 'comment' && <span>commented</span>}
              {a.type === 'change' && <span>{a.action === 'create' ? 'created this record' : a.action === 'state_change' ? 'changed the state' : 'updated this record'}</span>}
              {' · '}<time dateTime={a.at} title={fmt(a.at)}>{timeAgo(a.at)}</time>
            </div>
            {a.body && (
              <p className={`mt-1 whitespace-pre-wrap rounded-md border p-2 text-sm ${a.type === 'work_note' ? 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40' : 'border-border bg-surface'}`}>{a.body}</p>
            )}
            {a.type === 'change' && a.action !== 'create' && a.changes && (
              <ul className="mt-1 space-y-0.5 text-sm text-muted">
                {Object.entries(a.changes).map(([k, v]) => (
                  <li key={k}>
                    <span className="text-fg">{FIELD_LABEL[k] ?? k}</span>: {show(names?.[String(v.from)] ?? v.from)} → <span className="text-fg">{show(names?.[String(v.to)] ?? v.to)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  return (
    <div className="flex items-center justify-between py-2 text-sm text-muted">
      <span>{total} record{total === 1 ? '' : 's'}</span>
      <div className="flex items-center gap-2">
        <button className={btnCls} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <span>Page {page} of {Math.max(pages, 1)}</span>
        <button className={btnCls} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}
