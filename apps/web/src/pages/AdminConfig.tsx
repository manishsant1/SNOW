import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, hasRole } from '../api';
import { useAuth } from '../auth';
import { fmtDuration } from '../components/sla';
import { btnCls, ErrorMsg, fmt, inputCls, Pager, primaryBtn } from '../components/ui';
import { Paged } from '../types';

interface SlaDef {
  id: string; name: string; type: string; targetMinutes: number; warnPct: number; active: boolean;
  condition: { priority?: number[] }; pauseStates: string[]; stopStates: string[]; schedule: { name: string; timezone: string; windows: { days: number[]; start: string; end: string }[] } | null;
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function AdminSla() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const canEdit = hasRole(user, 'ADMIN');
  const defs = useQuery<SlaDef[]>({ queryKey: ['sla-defs'], queryFn: () => api('/sla/definitions') });
  const [edit, setEdit] = useState<{ id: string; targetMinutes: number; warnPct: number } | null>(null);
  const save = useMutation({
    mutationFn: (p: { id: string; active?: boolean; targetMinutes?: number; warnPct?: number }) => api(`/sla/definitions/${p.id}`, { method: 'PATCH', json: Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'id')) }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['sla-defs'] }); },
  });
  const sched = defs.data?.find((d) => d.schedule)?.schedule;
  return (
    <div>
      <h1 className="mb-1 text-xl font-semibold">Service level agreements</h1>
      <p className="mb-3 text-sm text-muted">
        Timers start when a ticket is created and pause while it is On Hold (resolution) or stop when work starts (response).
        Changes apply to tickets created afterwards.
      </p>
      <ErrorMsg error={defs.error ?? save.error} />
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted"><tr>{['Name', 'Type', 'Priority', 'Target', 'Warn at', 'Clock', 'Pauses on', 'Active', ''].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {defs.data?.map((d) => {
              const e = edit?.id === d.id ? edit : null;
              return (
                <tr key={d.id} className="border-b border-border last:border-0">
                  <td className="px-3 py-2 font-medium">{d.name}</td>
                  <td className="px-3 py-2">{d.type.toLowerCase()}</td>
                  <td className="px-3 py-2">{d.condition.priority?.map((p) => `P${p}`).join(', ') ?? 'any'}</td>
                  <td className="px-3 py-2">{e ? <input aria-label="Target minutes" type="number" min={1} className={`${inputCls} !w-24`} value={e.targetMinutes} onChange={(x) => setEdit({ ...e, targetMinutes: +x.target.value })} /> : fmtDuration(d.targetMinutes * 60000)}{e && ' min'}</td>
                  <td className="px-3 py-2">{e ? <input aria-label="Warn percent" type="number" min={1} max={100} className={`${inputCls} !w-20`} value={e.warnPct} onChange={(x) => setEdit({ ...e, warnPct: +x.target.value })} /> : `${d.warnPct}%`}</td>
                  <td className="px-3 py-2">{d.schedule ? d.schedule.name : '24×7'}</td>
                  <td className="px-3 py-2 text-muted">{d.pauseStates.join(', ') || '—'}</td>
                  <td className="px-3 py-2"><input type="checkbox" aria-label={`${d.name} active`} checked={d.active} disabled={!canEdit} onChange={() => save.mutate({ id: d.id, active: !d.active })} /></td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {canEdit && (e
                      ? <><button className={primaryBtn} onClick={() => save.mutate({ id: d.id, targetMinutes: e.targetMinutes, warnPct: e.warnPct })}>Save</button> <button className={btnCls} onClick={() => setEdit(null)}>Cancel</button></>
                      : <button className="text-brand underline" onClick={() => setEdit({ id: d.id, targetMinutes: d.targetMinutes, warnPct: d.warnPct })}>Edit</button>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sched && (
        <p className="mt-3 text-sm text-muted">
          <strong className="text-fg">{sched.name}</strong> ({sched.timezone}):{' '}
          {sched.windows.map((w) => `${w.days.map((d) => DAYS[d]).join('/')} ${w.start}–${w.end}`).join('; ')}. Holidays are not modelled yet.
        </p>
      )}
    </div>
  );
}

interface Template { id: string; key: string; channel: 'IN_APP' | 'EMAIL'; subject: string; body: string }
interface Mail { id: string; subject: string; body: string; status: string; taskNumber: string | null; createdAt: string; user: { name: string; email: string } }

export function AdminNotifications() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'templates' | 'outbox'>('templates');
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<Template | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const tpl = useQuery<Template[]>({ queryKey: ['templates'], queryFn: () => api('/notifications/templates') });
  const mail = useQuery<Paged<Mail>>({ queryKey: ['outbox', page], queryFn: () => api(`/notifications/email-outbox?page=${page}&pageSize=20`), enabled: tab === 'outbox' });
  const save = useMutation({
    mutationFn: (t: Template) => api(`/notifications/templates/${t.id}`, { method: 'PATCH', json: { subject: t.subject, body: t.body } }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['templates'] }); },
  });
  return (
    <div>
      <h1 className="mb-3 text-xl font-semibold">Notifications</h1>
      <div role="tablist" className="mb-3 flex gap-1">
        {(['templates', 'outbox'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-3 py-1.5 text-sm ${tab === t ? 'bg-brand text-brand-fg' : 'text-muted hover:bg-bg'}`}>
            {t === 'templates' ? 'Templates' : 'Email outbox (stub)'}
          </button>
        ))}
      </div>
      <ErrorMsg error={tpl.error ?? mail.error ?? save.error} />

      {tab === 'templates' && (
        <>
          <p className="mb-2 text-sm text-muted">Use <code>{'{{task.number}}'}</code>, <code>{'{{task.shortDescription}}'}</code>, <code>{'{{recipient.name}}'}</code>, <code>{'{{actor.name}}'}</code>, <code>{'{{comment.body}}'}</code>, <code>{'{{sla.name}}'}</code>, <code>{'{{link.portal}}'}</code>, <code>{'{{link.workspace}}'}</code>.</p>
          <ul className="space-y-2">
            {tpl.data?.map((t) => (
              <li key={t.id} className="rounded-lg border border-border bg-surface p-3">
                {edit?.id === t.id ? (
                  <div className="space-y-2">
                    <div className="text-sm font-medium">{t.key} <span className="text-muted">· {t.channel === 'EMAIL' ? 'email' : 'in-app'}</span></div>
                    <input aria-label="Subject" className={inputCls} value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} />
                    <textarea aria-label="Body" className={inputCls} rows={6} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
                    <div className="flex gap-2"><button className={primaryBtn} onClick={() => save.mutate(edit)}>Save</button><button className={btnCls} onClick={() => setEdit(null)}>Cancel</button></div>
                  </div>
                ) : (
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1 text-sm">
                      <div className="font-medium">{t.key} <span className="font-normal text-muted">· {t.channel === 'EMAIL' ? 'email' : 'in-app'}</span></div>
                      <div className="truncate">{t.subject}</div>
                      <div className="truncate text-muted">{t.body.replace(/\n/g, ' ')}</div>
                    </div>
                    <button className="text-sm text-brand underline" onClick={() => setEdit(t)}>Edit</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === 'outbox' && (
        <>
          <p className="mb-2 text-sm text-muted">Emails are not actually sent; this is what the stub “sent”.</p>
          <div className="overflow-x-auto rounded-lg border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-muted"><tr>{['When', 'To', 'Subject', 'Ticket', 'Status'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {mail.data?.items.map((m) => (
                  <Fragment key={m.id}>
                    <tr className="cursor-pointer border-b border-border hover:bg-bg" onClick={() => setOpen(open === m.id ? null : m.id)}>
                      <td className="whitespace-nowrap px-3 py-2 text-muted">{fmt(m.createdAt)}</td>
                      <td className="px-3 py-2">{m.user.name}<div className="text-xs text-muted">{m.user.email}</div></td>
                      <td className="px-3 py-2"><button className="text-left text-brand underline" aria-expanded={open === m.id}>{m.subject}</button></td>
                      <td className="px-3 py-2">{m.taskNumber}</td>
                      <td className="px-3 py-2">{m.status}</td>
                    </tr>
                    {open === m.id && <tr className="border-b border-border bg-bg"><td colSpan={5} className="whitespace-pre-wrap px-3 py-3 text-sm">{m.body}</td></tr>}
                  </Fragment>
                ))}
                {mail.data && !mail.data.items.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-muted">No emails yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {mail.data && <Pager page={mail.data.page} pages={mail.data.pages} total={mail.data.total} onPage={setPage} />}
        </>
      )}
    </div>
  );
}
