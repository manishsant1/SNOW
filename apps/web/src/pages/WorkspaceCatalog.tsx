import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { btnCls, ErrorMsg, Field, fmt, inputCls, Pager, primaryBtn, Select, StateBadge, Timeline, useDebounced } from '../components/ui';
import { ActivityItem, CatalogTaskRow, Paged, RequestRow } from '../types';

// ───────────── requests list ─────────────
export function RequestList() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(true);
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery<Paged<RequestRow>>({
    queryKey: ['requests', 'ws', dq, open, page],
    queryFn: () => api(`/requests?pageSize=25&page=${page}${open ? '&open=true' : ''}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`),
    placeholderData: (d) => d,
  });
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Requests</h1>
        <input aria-label="Search requests" className={`${inputCls} !w-64`} placeholder="Search number or item…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={open} onChange={(e) => { setOpen(e.target.checked); setPage(1); }} /> Open only</label>
      </div>
      <ErrorMsg error={error} />
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted"><tr>{['Request', 'Item', 'Requested by', 'State', 'Opened', 'Updated'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {isLoading && <tr><td colSpan={6} className="px-3 py-6 text-center text-muted">Loading…</td></tr>}
            {data?.items.map((r) => (
              <tr key={r.id} className="border-b border-border last:border-0 hover:bg-bg">
                <td className="whitespace-nowrap px-3 py-2"><Link className="text-brand underline" to={`/workspace/requests/${r.number}`}>{r.number}</Link><span className="text-muted"> / {r.itemNumber}</span></td>
                <td className="px-3 py-2">{r.item}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.caller.name}</td>
                <td className="px-3 py-2"><StateBadge s={r.state} /></td>
                <td className="whitespace-nowrap px-3 py-2 text-muted">{fmt(r.openedAt)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-muted">{fmt(r.updatedAt)}</td>
              </tr>
            ))}
            {data && !data.items.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted">No requests.</td></tr>}
          </tbody>
        </table>
      </div>
      {data && <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />}
    </div>
  );
}

// ───────────── fulfillment tasks ─────────────
export function TaskList() {
  const [state, setState] = useState('open');
  const [who, setWho] = useState('');
  const [page, setPage] = useState(1);
  const qs = `pageSize=25&page=${page}${state === 'open' ? '&open=true' : state ? `&state=${encodeURIComponent(state)}` : ''}${who ? `&assignedToId=${who}` : ''}`;
  const { data, isLoading, error } = useQuery<Paged<CatalogTaskRow>>({ queryKey: ['catalog-tasks', qs], queryFn: () => api(`/catalog-tasks?${qs}`), placeholderData: (d) => d });
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Fulfillment tasks</h1>
        <Select aria-label="State" className="!w-auto" value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}>
          <option value="open">Ready to work (Open / In Progress)</option><option value="Pending">Waiting for earlier steps</option><option value="Closed Complete">Closed</option><option value="">All</option>
        </Select>
        <Select aria-label="Assigned to" className="!w-auto" value={who} onChange={(e) => { setWho(e.target.value); setPage(1); }}>
          <option value="">Anyone</option><option value="me">Me</option><option value="unassigned">Unassigned</option>
        </Select>
      </div>
      <ErrorMsg error={error} />
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted"><tr>{['Task', 'Description', 'Request', 'Requested for', 'Group', 'Assigned to', 'State'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {isLoading && <tr><td colSpan={7} className="px-3 py-6 text-center text-muted">Loading…</td></tr>}
            {data?.items.map((t) => (
              <tr key={t.id} className="border-b border-border last:border-0 hover:bg-bg">
                <td className="whitespace-nowrap px-3 py-2"><Link className="text-brand underline" to={`/workspace/tasks/${t.number}`}>{t.number}</Link></td>
                <td className="max-w-sm truncate px-3 py-2" title={t.shortDescription}>{t.shortDescription}</td>
                <td className="whitespace-nowrap px-3 py-2"><Link className="text-brand underline" to={`/workspace/requests/${t.requestNumber}`}>{t.requestNumber}</Link></td>
                <td className="whitespace-nowrap px-3 py-2">{t.requester.name}</td>
                <td className="whitespace-nowrap px-3 py-2">{t.assignmentGroup?.name}</td>
                <td className="whitespace-nowrap px-3 py-2">{t.assignedTo?.name ?? <span className="text-muted">Unassigned</span>}</td>
                <td className="px-3 py-2"><StateBadge s={t.state} /></td>
              </tr>
            ))}
            {data && !data.items.length && <tr><td colSpan={7} className="px-3 py-8 text-center text-muted">No tasks.</td></tr>}
          </tbody>
        </table>
      </div>
      {data && <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} />}
    </div>
  );
}

interface TaskDetailData {
  id: string; number: string; shortDescription: string; description: string | null; state: string; stage: number; version: number;
  requester: { name: string; email: string }; assignedTo: { name: string } | null; assignedToId: string | null; assignmentGroup: { id: string; name: string } | null;
  request: { number: string; itemNumber: string; state: string; item: string; answers: { key: string; label: string; value: string }[] };
  siblings: { number: string; shortDescription: string; state: string; stage: number }[]; allowed: string[];
}

export function TaskDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [notes, setNotes] = useState('');
  const [note, setNote] = useState('');
  const [kind, setKind] = useState<'WORK_NOTE' | 'COMMENT'>('WORK_NOTE');
  const t = useQuery<TaskDetailData>({ queryKey: ['catalog-task', id], queryFn: () => api(`/catalog-tasks/${id}`) });
  const act = useQuery<ActivityItem[]>({ queryKey: ['catalog-task-activity', id], queryFn: () => api(`/catalog-tasks/${id}/activity`) });
  const members = useQuery<Paged<{ id: string; name: string }>>({
    queryKey: ['agents', t.data?.assignmentGroup?.id], enabled: !!t.data?.assignmentGroup,
    queryFn: () => api(`/users?pageSize=100&groupId=${t.data!.assignmentGroup!.id}`),
  });
  const refresh = () => { for (const k of ['catalog-task', 'catalog-task-activity', 'catalog-tasks', 'request', 'requests']) qc.invalidateQueries({ queryKey: [k] }); };
  const update = useMutation({
    mutationFn: (p: Record<string, unknown>) => api(`/catalog-tasks/${id}`, { method: 'PATCH', json: { ...p, version: t.data!.version } }),
    onSuccess: () => { setNotes(''); refresh(); },
  });
  const post = useMutation({ mutationFn: () => api(`/catalog-tasks/${id}/comments`, { method: 'POST', json: { kind, body: note } }), onSuccess: () => { setNote(''); refresh(); } });
  if (t.isLoading) return <p role="status">Loading…</p>;
  if (t.error || !t.data) return <ErrorMsg error={t.error ?? new Error('Not found')} />;
  const d = t.data;
  const closed = ['Closed Complete', 'Closed Incomplete', 'Cancelled'].includes(d.state);
  const label = (s: string) => (s === 'In Progress' ? (d.state === 'Open' ? 'Start work' : 'Resume') : s === 'Open' ? 'Put back' : s);

  return (
    <div className="space-y-4">
      <Link to="/workspace/tasks" className="text-sm text-brand underline">← Tasks</Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{d.number}</h1><StateBadge s={d.state} />
        <span className="text-sm text-muted">Step {d.stage} · {d.assignmentGroup?.name} · for {d.requester.name}</span>
      </div>
      <p className="text-lg">{d.shortDescription}</p>
      {d.description && <p className="whitespace-pre-wrap rounded-lg border border-border bg-surface p-3 text-sm">{d.description}</p>}

      {d.state === 'Pending' && <p className="rounded-md border border-border bg-surface p-3 text-sm text-muted">This task opens automatically when the previous step is complete.</p>}
      <ErrorMsg error={update.error} />

      {!closed && d.state !== 'Pending' && (
        <section className="rounded-lg border border-border bg-surface p-3" aria-label="Actions">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Assigned to">
              <Select className="!w-56" value={d.assignedToId ?? ''} onChange={(e) => update.mutate({ assignedToId: e.target.value || null })}>
                <option value="">Unassigned</option>{members.data?.items.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </Field>
            {d.assignedToId !== user?.id && <button className={btnCls} onClick={() => update.mutate({ assignedToId: user!.id })}>Assign to me</button>}
          </div>
          <div className="mt-3">
            <label htmlFor="cn" className="mb-1 block text-sm text-muted">Closing notes (required if you cannot complete it)</label>
            <textarea id="cn" className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {d.allowed.map((s) => (
              <button key={s} className={s === 'Closed Complete' ? primaryBtn : btnCls} disabled={update.isPending} onClick={() => update.mutate({ state: s, notes: notes || undefined })}>{label(s)}</button>
            ))}
          </div>
        </section>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-lg border border-border bg-surface p-4">
          <h2 className="mb-2 font-medium">Request <Link className="text-brand underline" to={`/workspace/requests/${d.request.number}`}>{d.request.number}</Link> · {d.request.item}</h2>
          <dl className="space-y-1.5 text-sm">
            {d.request.answers.map((a) => (<div key={a.key}><dt className="text-muted">{a.label}</dt><dd className="whitespace-pre-wrap">{a.value}</dd></div>))}
          </dl>
        </section>
        <section className="rounded-lg border border-border bg-surface p-4">
          <h2 className="mb-2 font-medium">All steps</h2>
          <ul className="space-y-1 text-sm">
            {d.siblings.map((s) => (
              <li key={s.number} className="flex flex-wrap items-center gap-2"><span className="text-muted">{s.stage}.</span><StateBadge s={s.state} />{s.number === d.number ? <strong>{s.shortDescription}</strong> : s.shortDescription}</li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-label="Activity">
        <h2 className="mb-2 font-medium">Activity</h2>
        <form className="mb-3 space-y-2 rounded-lg border border-border bg-surface p-3" onSubmit={(e) => { e.preventDefault(); if (note.trim()) post.mutate(); }}>
          <div role="tablist" aria-label="Note type" className="flex gap-1">
            {([['WORK_NOTE', 'Work note (internal)'], ['COMMENT', 'Customer comment']] as const).map(([k, l]) => (
              <button type="button" role="tab" key={k} aria-selected={kind === k} onClick={() => setKind(k)} className={`rounded-md px-2.5 py-1 text-sm ${kind === k ? 'bg-brand text-brand-fg' : 'text-muted hover:bg-bg'}`}>{l}</button>
            ))}
          </div>
          <label htmlFor="tn" className="sr-only">Note</label>
          <textarea id="tn" className={inputCls} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={kind === 'WORK_NOTE' ? 'Visible to agents only…' : 'Comment…'} />
          <p className="text-xs text-muted">To reach the requester, comment on the request itself.</p>
          <button className={primaryBtn} disabled={!note.trim() || post.isPending}>Post</button>
          <ErrorMsg error={post.error} />
        </form>
        <Timeline items={act.data ?? []} />
      </section>
    </div>
  );
}

export const redirectToTasks = (n: ReturnType<typeof useNavigate>) => n('/workspace/tasks');
