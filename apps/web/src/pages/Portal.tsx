import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { btnCls, ErrorMsg, Field, fmt, inputCls, primaryBtn, Select, StateBadge, Timeline, useMeta } from '../components/ui';
import { MyRequests } from './PortalCatalog';
import { ActivityItem, Incident, Paged } from '../types';

const IMPACT_CHOICES = [
  [3, 'Just me'],
  [2, 'My team or department'],
  [1, 'Most of the company'],
] as const;
const URGENCY_CHOICES = [
  [3, 'I can work around it'],
  [2, 'It slows my work down'],
  [1, 'I cannot work at all'],
] as const;

export function PortalHome() {
  const { user } = useAuth();
  const [showAll, setShowAll] = useState(false);
  const { data, isLoading, error } = useQuery<Paged<Incident>>({
    queryKey: ['my-tickets', showAll],
    queryFn: () => api(`/incidents?pageSize=50&sort=-updatedAt${showAll ? '' : '&open=true'}`),
  });
  return (
    <>
      <h1 className="text-2xl font-semibold">Hi {user?.name.split(' ')[0]}, how can we help?</h1>
      <div className="mt-5 grid gap-4 sm:grid-cols-3">
        <Link to="/portal/incidents/new" className="rounded-lg border border-border bg-surface p-4 hover:border-brand">
          <h2 className="font-medium">Report an issue</h2>
          <p className="mt-1 text-sm text-muted">Something is broken or not working as expected.</p>
        </Link>
        <Link to="/portal/catalog" className="rounded-lg border border-border bg-surface p-4 hover:border-brand">
          <h2 className="font-medium">Request something</h2>
          <p className="mt-1 text-sm text-muted">Laptops, software, access and more.</p>
        </Link>
        <div className="rounded-lg border border-border bg-surface p-4 opacity-70">
          <h2 className="font-medium">Knowledge base</h2>
          <p className="mt-1 text-sm text-muted">Search articles — coming in Phase 5.</p>
        </div>
      </div>

      <div className="mt-8"><MyRequests limit={10} /></div>

      <div className="mt-8 flex items-center justify-between">
        <h2 className="text-lg font-semibold">My incidents</h2>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Include resolved &amp; closed
        </label>
      </div>
      <ErrorMsg error={error} />
      <div className="mt-2 overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted">
            <tr>{['Number', 'Summary', 'Status', 'Last updated'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {isLoading && <tr><td className="px-3 py-4 text-muted" colSpan={4}>Loading…</td></tr>}
            {data?.items.map((i) => (
              <tr key={i.id} className="border-b border-border last:border-0 hover:bg-bg">
                <td className="px-3 py-2"><Link className="text-brand underline" to={`/portal/tickets/${i.number}`}>{i.number}</Link></td>
                <td className="px-3 py-2">{i.shortDescription}</td>
                <td className="px-3 py-2"><StateBadge s={i.state} /></td>
                <td className="px-3 py-2 text-muted">{fmt(i.updatedAt)}</td>
              </tr>
            ))}
            {data && !data.items.length && <tr><td className="px-3 py-6 text-center text-muted" colSpan={4}>No tickets to show.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function PortalNewIncident() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const [f, setF] = useState({ shortDescription: '', description: '', category: '', impact: 3, urgency: 3 });
  const m = useMutation({
    mutationFn: () => api<Incident>('/incidents', { method: 'POST', json: { ...f, category: f.category || undefined } }),
    onSuccess: (i) => { qc.invalidateQueries({ queryKey: ['my-tickets'] }); nav(`/portal/tickets/${i.number}`); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(); };
  return (
    <form onSubmit={submit} className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl font-semibold">Report an issue</h1>
      <Field label="What is the problem? *">
        <input className={inputCls} required minLength={3} maxLength={200} value={f.shortDescription} autoFocus
          onChange={(e) => setF({ ...f, shortDescription: e.target.value })} placeholder="e.g. Cannot connect to VPN" />
      </Field>
      <Field label="Tell us more" hint="What happened, when it started, any error messages.">
        <textarea className={inputCls} rows={5} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Category">
          <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">Not sure</option>
            {meta?.categories.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </Field>
        <Field label="Who is affected?">
          <Select value={f.impact} onChange={(e) => setF({ ...f, impact: +e.target.value })}>
            {IMPACT_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        <Field label="How urgent is it?">
          <Select value={f.urgency} onChange={(e) => setF({ ...f, urgency: +e.target.value })}>
            {URGENCY_CHOICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
      </div>
      <p className="rounded-md border border-dashed border-border p-3 text-sm text-muted">Suggested knowledge articles will appear here as you type (Phase 5).</p>
      <ErrorMsg error={m.error} />
      <div className="flex gap-2">
        <button className={primaryBtn} disabled={m.isPending}>{m.isPending ? 'Submitting…' : 'Submit'}</button>
        <Link to="/portal" className={btnCls}>Cancel</Link>
      </div>
    </form>
  );
}

const STEPS = ['New', 'In Progress', 'Resolved', 'Closed'];

export function PortalTicket() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const inc = useQuery<Incident>({ queryKey: ['ticket', id], queryFn: () => api(`/incidents/${id}`) });
  const act = useQuery<ActivityItem[]>({ queryKey: ['ticket-activity', id], queryFn: () => api(`/incidents/${id}/activity`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['ticket', id] }); qc.invalidateQueries({ queryKey: ['ticket-activity', id] }); qc.invalidateQueries({ queryKey: ['my-tickets'] }); };
  const comment = useMutation({
    mutationFn: () => api(`/incidents/${id}/comments`, { method: 'POST', json: { kind: 'COMMENT', body: text } }),
    onSuccess: () => { setText(''); refresh(); },
  });
  const move = useMutation({
    mutationFn: (state: string) => api(`/incidents/${id}`, { method: 'PATCH', json: { state } }),
    onSuccess: refresh,
  });
  if (inc.isLoading) return <p role="status">Loading…</p>;
  if (inc.error) return <ErrorMsg error={inc.error} />;
  const i = inc.data!;
  const step = i.state === 'On Hold' ? 1 : STEPS.indexOf(i.state);
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link to="/portal" className="text-sm text-brand underline">← My tickets</Link>
      <div>
        <p className="text-sm text-muted">{i.number}</p>
        <h1 className="text-2xl font-semibold">{i.shortDescription}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted">
          <StateBadge s={i.state} /> Opened {fmt(i.openedAt)}
          {i.assignedTo && <span>· Handled by {i.assignedTo.name}</span>}
        </div>
      </div>

      {i.state !== 'Cancelled' && (
        <ol aria-label="Progress" className="flex gap-1">
          {STEPS.map((s, n) => (
            <li key={s} aria-current={n === step ? 'step' : undefined}
              className={`flex-1 rounded px-2 py-1 text-center text-xs ${n <= step ? 'bg-brand text-brand-fg' : 'bg-bg text-muted border border-border'}`}>{s}</li>
          ))}
        </ol>
      )}
      {i.state === 'On Hold' && <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">On hold: {i.onHoldReason}</p>}

      {i.state === 'Resolved' && (
        <section className="rounded-lg border border-green-300 bg-green-50 p-4 dark:border-green-800 dark:bg-green-950/40">
          <h2 className="font-medium">We think this is resolved</h2>
          <p className="mt-1 text-sm">{i.resolutionNotes}</p>
          <div className="mt-3 flex gap-2">
            <button className={primaryBtn} disabled={move.isPending} onClick={() => move.mutate('Closed')}>Yes, close it</button>
            <button className={btnCls} disabled={move.isPending} onClick={() => move.mutate('In Progress')}>No, it is still broken</button>
          </div>
          <ErrorMsg error={move.error} />
        </section>
      )}

      {i.description && <p className="whitespace-pre-wrap rounded-lg border border-border bg-surface p-4 text-sm">{i.description}</p>}

      <section>
        <h2 className="mb-2 text-lg font-semibold">Updates</h2>
        {i.state !== 'Closed' && (
          <form className="mb-4 space-y-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) comment.mutate(); }}>
            <label className="block text-sm text-muted" htmlFor="c">Add a comment</label>
            <textarea id="c" className={inputCls} rows={3} value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) comment.mutate(); }} />
            <ErrorMsg error={comment.error} />
            <button className={primaryBtn} disabled={!text.trim() || comment.isPending}>Send</button>
          </form>
        )}
        <Timeline items={act.data ?? []} />
      </section>
    </div>
  );
}
