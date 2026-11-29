import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Answers, DynamicForm, initialAnswers, submittable } from '../components/DynamicForm';
import { btnCls, ErrorMsg, fmt, inputCls, primaryBtn, StateBadge, Timeline } from '../components/ui';
import { ActivityItem, ApprovalRow, CatalogCategory, CatalogItemDetail, Paged, RequestDetailData, RequestRow } from '../types';

// ───────────── browse ─────────────
export function PortalCatalog() {
  const [q, setQ] = useState('');
  const { data, isLoading, error } = useQuery<CatalogCategory[]>({ queryKey: ['catalog'], queryFn: () => api('/catalog') });
  const needle = q.trim().toLowerCase();
  const cats = (data ?? []).map((c) => ({ ...c, items: c.items.filter((i) => !needle || `${i.name} ${i.shortDescription}`.toLowerCase().includes(needle)) })).filter((c) => c.items.length);
  return (
    <div>
      <h1 className="text-2xl font-semibold">Service catalog</h1>
      <div className="mt-3 max-w-md">
        <label htmlFor="cq" className="sr-only">Search the catalog</label>
        <input id="cq" className={inputCls} placeholder="Search the catalog…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ErrorMsg error={error} />
      {isLoading && <p className="mt-4 text-muted" role="status">Loading…</p>}
      {cats.map((c) => (
        <section key={c.id} className="mt-6" aria-labelledby={`cat-${c.id}`}>
          <h2 id={`cat-${c.id}`} className="text-lg font-semibold">{c.icon} {c.name}</h2>
          {c.description && <p className="text-sm text-muted">{c.description}</p>}
          <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {c.items.map((i) => (
              <li key={i.id}>
                <Link to={`/portal/catalog/${i.id}`} className="block h-full rounded-lg border border-border bg-surface p-4 hover:border-brand">
                  <div className="font-medium"><span aria-hidden>{i.icon}</span> {i.name}</div>
                  <p className="mt-1 text-sm text-muted">{i.shortDescription}</p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data && !cats.length && <p className="mt-6 text-muted">Nothing matches “{q}”.</p>}
    </div>
  );
}

// ───────────── order form ─────────────
export function PortalCatalogItem() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: item, error } = useQuery<CatalogItemDetail>({ queryKey: ['catalog-item', id], queryFn: () => api(`/catalog/items/${id}`) });
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const values = answers ?? (item ? initialAnswers(item.formSchema) : {});
  const submit = useMutation<RequestDetailData, Error>({
    mutationFn: () => api<RequestDetailData>('/requests', { method: 'POST', json: { itemId: id, variables: submittable(item!.formSchema, values) } }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['requests'] }); qc.invalidateQueries({ queryKey: ['approval-count'] }); nav(`/portal/requests/${r.number}`); },
    onError: (e) => setFieldErrors((e as ApiError).errors ?? {}),
  });
  if (error) return <ErrorMsg error={error} />;
  if (!item) return <p role="status">Loading…</p>;
  return (
    <form className="mx-auto max-w-2xl" onSubmit={(e) => { e.preventDefault(); setFieldErrors({}); submit.mutate(); }} noValidate>
      <Link to="/portal/catalog" className="text-sm text-brand underline">← Catalog</Link>
      <h1 className="mt-2 text-2xl font-semibold"><span aria-hidden>{item.icon}</span> {item.name}</h1>
      <p className="mt-1 text-muted">{item.description ?? item.shortDescription}</p>

      <div className="mt-4 rounded-lg border border-border bg-surface p-4">
        <DynamicForm schema={item.formSchema} values={values} onChange={setAnswers} errors={fieldErrors} />
      </div>

      <section className="mt-4 rounded-lg border border-border bg-surface p-4 text-sm" aria-label="What happens next">
        <h2 className="font-medium">What happens next</h2>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-muted">
          {item.approvalSteps.length ? item.approvalSteps.map((s) => <li key={s.name}>{s.name}{s.conditional && ' (only if needed for your request)'}</li>) : <li>No approval needed</li>}
          {item.fulfillmentSteps > 0 && <li>Our team completes {item.fulfillmentSteps} fulfillment step{item.fulfillmentSteps > 1 ? 's' : ''}</li>}
          <li>You are notified when it is done</li>
        </ol>
      </section>

      {submit.error && !Object.keys(fieldErrors).length && <div className="mt-3"><ErrorMsg error={submit.error} /></div>}
      {!!Object.keys(fieldErrors).length && <p role="alert" className="mt-3 text-sm text-danger">Please correct the highlighted fields.</p>}
      <div className="mt-4 flex gap-2">
        <button className={primaryBtn} disabled={submit.isPending}>{submit.isPending ? 'Submitting…' : 'Submit request'}</button>
        <Link to="/portal/catalog" className={btnCls}>Cancel</Link>
      </div>
    </form>
  );
}

// ───────────── my requests (home section + list) ─────────────
export function MyRequests({ limit = 50 }: { limit?: number }) {
  const [all, setAll] = useState(false);
  const { data, isLoading, error } = useQuery<Paged<RequestRow>>({
    queryKey: ['requests', 'mine', all, limit],
    queryFn: () => api(`/requests?mine=true&pageSize=${limit}${all ? '' : '&open=true'}`),
  });
  return (
    <section aria-label="My requests">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">My requests</h2>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include completed</label>
      </div>
      <ErrorMsg error={error} />
      <div className="mt-2 overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted"><tr>{['Number', 'Item', 'Status', 'Updated'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {isLoading && <tr><td colSpan={4} className="px-3 py-4 text-muted">Loading…</td></tr>}
            {data?.items.map((r) => (
              <tr key={r.id} className="border-b border-border last:border-0 hover:bg-bg">
                <td className="px-3 py-2"><Link className="text-brand underline" to={`/portal/requests/${r.number}`}>{r.number}</Link></td>
                <td className="px-3 py-2">{r.item ?? r.shortDescription}</td>
                <td className="px-3 py-2"><StateBadge s={r.state} /></td>
                <td className="px-3 py-2 text-muted">{fmt(r.updatedAt)}</td>
              </tr>
            ))}
            {data && !data.items.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted">No requests yet. <Link className="text-brand underline" to="/portal/catalog">Browse the catalog</Link></td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ───────────── request tracking (shared by portal and workspace) ─────────────
const APPROVAL_STYLE: Record<string, string> = { requested: '⏳ Waiting', approved: '✔ Approved', rejected: '✖ Rejected', cancelled: '– Withdrawn' };

export function RequestDetail({ area }: { area: 'portal' | 'workspace' }) {
  const { id } = useParams();
  const qc = useQueryClient();
  const agent = area === 'workspace';
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'COMMENT' | 'WORK_NOTE'>(agent ? 'WORK_NOTE' : 'COMMENT');
  const q = useQuery<RequestDetailData>({ queryKey: ['request', id], queryFn: () => api(`/requests/${id}`), refetchInterval: 15_000 });
  const act = useQuery<ActivityItem[]>({ queryKey: ['request-activity', id], queryFn: () => api(`/requests/${id}/activity`) });
  const refresh = () => { for (const k of ['request', 'request-activity', 'requests', 'approval-count', 'catalog-tasks']) qc.invalidateQueries({ queryKey: [k] }); };
  const post = useMutation({ mutationFn: () => api(`/requests/${id}/comments`, { method: 'POST', json: { kind, body: text } }), onSuccess: () => { setText(''); refresh(); } });
  const cancel = useMutation({ mutationFn: () => api(`/requests/${id}/cancel`, { method: 'POST' }), onSuccess: refresh });
  const names = useMemo(() => ({}), []);
  if (q.isLoading) return <p role="status">Loading…</p>;
  if (q.error || !q.data) return <ErrorMsg error={q.error ?? new Error('Not found')} />;
  const r = q.data;
  const back = agent ? '/workspace/requests' : '/portal';
  const taskLink = (n: string) => (agent ? <Link className="text-brand underline" to={`/workspace/tasks/${n}`}>{n}</Link> : <span className="text-muted">{n}</span>);
  const tasksByStage = [...new Set(r.tasks.map((t) => t.stage))].sort((a, b) => a - b);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <Link to={back} className="text-sm text-brand underline">← {agent ? 'Requests' : 'My tickets'}</Link>
      <div>
        <p className="text-sm text-muted">{r.number} · {r.item.number}</p>
        <h1 className="text-2xl font-semibold"><span aria-hidden>{r.item.icon}</span> {r.item.name}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted">
          <StateBadge s={r.state} /> Requested by {r.requester.name} · {fmt(r.openedAt)}{r.closedAt && ` · closed ${fmt(r.closedAt)}`}
          {r.canCancel && <button className="ml-auto rounded-md border border-border px-2.5 py-1 text-fg hover:bg-bg" disabled={cancel.isPending} onClick={() => confirm('Cancel this request?') && cancel.mutate()}>Cancel request</button>}
        </p>
        <ErrorMsg error={cancel.error} />
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Details">
          <h2 className="mb-2 font-medium">Details</h2>
          <dl className="space-y-1.5 text-sm">
            {r.item.answers.map((a) => (<div key={a.key}><dt className="text-muted">{a.label}</dt><dd className="whitespace-pre-wrap">{a.value}</dd></div>))}
            {!r.item.answers.length && <p className="text-muted">No extra details.</p>}
          </dl>
        </section>

        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Approvals">
          <h2 className="mb-2 font-medium">Approvals</h2>
          {!r.approvals.length ? <p className="text-sm text-muted">{r.item.approvalState === 'not_required' ? 'No approval was needed.' : 'Not started yet.'}</p> : (
            <ol className="space-y-2 text-sm">
              {r.approvals.map((a) => (
                <li key={a.id}>
                  <div className="font-medium">{a.stepName}</div>
                  <div className="text-muted">{APPROVAL_STYLE[a.state]}{a.state === 'requested' && a.approver && ` — ${a.approver.name}`}{a.decidedBy && ` by ${a.decidedBy.name}`}{a.decidedAt && ` · ${fmt(a.decidedAt)}`}</div>
                  {a.comments && <p className="mt-0.5 rounded bg-bg px-2 py-1">“{a.comments}”</p>}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      {!!r.tasks.length && (
        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Progress">
          <h2 className="mb-2 font-medium">Fulfillment progress</h2>
          <ol className="space-y-2">
            {tasksByStage.map((s) => (
              <li key={s}>
                <div className="text-xs uppercase tracking-wide text-muted">Step {s}</div>
                <ul className="mt-1 space-y-1">
                  {r.tasks.filter((t) => t.stage === s).map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <StateBadge s={t.state} /> {t.shortDescription} {agent && <>· {taskLink(t.number)}{t.group && <span className="text-muted"> · {t.group}{t.assignedTo && ` · ${t.assignedTo.name}`}</span>}</>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section aria-label="Activity">
        <h2 className="mb-2 text-lg font-semibold">Updates</h2>
        {!['Cancelled'].includes(r.state) && (
          <form className="mb-4 space-y-2 rounded-lg border border-border bg-surface p-3" onSubmit={(e) => { e.preventDefault(); if (text.trim()) post.mutate(); }}>
            {agent && (
              <div role="tablist" aria-label="Note type" className="flex gap-1">
                {([['WORK_NOTE', 'Work note (internal)'], ['COMMENT', 'Customer comment']] as const).map(([k, l]) => (
                  <button type="button" role="tab" key={k} aria-selected={kind === k} onClick={() => setKind(k)} className={`rounded-md px-2.5 py-1 text-sm ${kind === k ? 'bg-brand text-brand-fg' : 'text-muted hover:bg-bg'}`}>{l}</button>
                ))}
              </div>
            )}
            <label htmlFor="rc" className="sr-only">Add a comment</label>
            <textarea id="rc" className={inputCls} rows={3} placeholder="Add a comment…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) post.mutate(); }} />
            <ErrorMsg error={post.error} />
            <button className={primaryBtn} disabled={!text.trim() || post.isPending}>Post</button>
          </form>
        )}
        <Timeline items={act.data ?? []} names={names} />
      </section>
    </div>
  );
}

// ───────────── approvals inbox ─────────────
export function Approvals() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'requested' | 'all'>('requested');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const { data, isLoading, error } = useQuery<ApprovalRow[]>({ queryKey: ['approvals', tab], queryFn: () => api(`/approvals?state=${tab}`) });
  const decide = useMutation({
    mutationFn: (p: { id: string; decision: 'approved' | 'rejected' }) => api(`/approvals/${p.id}/decide`, { method: 'POST', json: { decision: p.decision, comments: notes[p.id] } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['approvals'] }); qc.invalidateQueries({ queryKey: ['approval-count'] }); qc.invalidateQueries({ queryKey: ['requests'] }); },
  });
  const err = decide.error instanceof ApiError ? decide.error : null;
  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-2xl font-semibold">Approvals</h1>
      <div role="tablist" className="mt-3 flex gap-1">
        {([['requested', 'Waiting for me'], ['all', 'History']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-md px-3 py-1.5 text-sm ${tab === k ? 'bg-brand text-brand-fg' : 'text-muted hover:bg-bg'}`}>{l}</button>
        ))}
      </div>
      <ErrorMsg error={error} />
      {err && <div className="mt-3"><ErrorMsg error={err} /></div>}
      {isLoading && <p className="mt-4 text-muted" role="status">Loading…</p>}
      <ul className="mt-4 space-y-3">
        {data?.map((a) => (
          <li key={a.id} className="rounded-lg border border-border bg-surface p-4">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="font-medium">{a.request.item}</h2>
              <span className="text-sm text-muted">{a.request.number} · for {a.request.requester.name}</span>
              <span className="ml-auto text-sm text-muted">{a.stepName}{a.viaGroup && ` · via ${a.viaGroup}`}</span>
            </div>
            <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {a.request.details.map((d) => (<div key={d.key}><dt className="text-muted">{d.label}</dt><dd className="whitespace-pre-wrap">{d.value}</dd></div>))}
            </dl>
            {a.state === 'requested' ? (
              <div className="mt-3 space-y-2">
                <label htmlFor={`n-${a.id}`} className="sr-only">Comments</label>
                <input id={`n-${a.id}`} className={inputCls} placeholder="Comments (required to reject)" value={notes[a.id] ?? ''} onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })} />
                <div className="flex gap-2">
                  <button className={primaryBtn} disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: 'approved' })}>Approve</button>
                  <button className={btnCls} disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: 'rejected' })}>Reject</button>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted">{APPROVAL_STYLE[a.state]} · {fmt(a.decidedAt)}{a.comments && ` · “${a.comments}”`}</p>
            )}
          </li>
        ))}
      </ul>
      {data && !data.length && <p className="mt-6 text-center text-muted">{tab === 'requested' ? 'Nothing is waiting for your approval.' : 'No approvals yet.'}</p>}
    </div>
  );
}
