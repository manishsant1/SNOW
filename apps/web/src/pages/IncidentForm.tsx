import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { btnCls, ErrorMsg, Field, fmt, inputCls, PriorityBadge, primaryBtn, Select, StateBadge, Timeline, useMeta } from '../components/ui';
import { SlaPanel } from '../components/sla';
import { ActivityItem, Incident, IMPACT_LABEL, Paged } from '../types';

type Opt = { id: string; name: string };

function useGroupsAndAgents(groupId: string | null | undefined) {
  const groups = useQuery<Paged<Opt>>({ queryKey: ['groups-all'], queryFn: () => api('/groups?pageSize=100') });
  const agents = useQuery<Paged<Opt>>({
    queryKey: ['agents', groupId ?? 'all'],
    queryFn: () => api(`/users?pageSize=100${groupId ? `&groupId=${groupId}` : '&role=AGENT'}`),
  });
  return { groups: groups.data?.items ?? [], agents: agents.data?.items ?? [] };
}

const levels = (m: Record<number, string>) => [1, 2, 3].map((v) => <option key={v} value={v}>{v} – {m[v]}</option>);

// ────────────── New incident ──────────────
export function NewIncident() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const [f, setF] = useState({ callerId: '', shortDescription: '', description: '', category: '', impact: 3, urgency: 3, assignmentGroupId: '', assignedToId: '', contactType: 'phone' });
  const { groups, agents } = useGroupsAndAgents(f.assignmentGroupId || null);
  const callers = useQuery<Paged<Opt & { email: string }>>({ queryKey: ['all-users'], queryFn: () => api('/users?pageSize=200') });
  const create = useMutation({
    mutationFn: () => api<Incident>('/incidents', {
      method: 'POST',
      json: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')),
    }),
    onSuccess: (i) => { qc.invalidateQueries({ queryKey: ['incidents'] }); nav(`/workspace/incidents/${i.number}`); },
  });
  const prio = meta?.matrix.find((m) => m.impact === f.impact && m.urgency === f.urgency)?.priority;
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }} className="mx-auto max-w-4xl space-y-4">
      <h1 className="text-xl font-semibold">New incident</h1>
      <div className="grid gap-4 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2">
        <Field label="Caller">
          <Select value={f.callerId} onChange={(e) => setF({ ...f, callerId: e.target.value })}>
            <option value="">Me</option>
            {callers.data?.items.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
          </Select>
        </Field>
        <Field label="Contact type">
          <Select value={f.contactType} onChange={(e) => setF({ ...f, contactType: e.target.value })}>
            {meta?.contactTypes.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Short description *">
            <input className={inputCls} required minLength={3} maxLength={200} autoFocus value={f.shortDescription} onChange={(e) => setF({ ...f, shortDescription: e.target.value })} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Description"><textarea className={inputCls} rows={4} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        </div>
        <Field label="Category">
          <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">—</option>{meta?.categories.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="Impact"><Select value={f.impact} onChange={(e) => setF({ ...f, impact: +e.target.value })}>{levels(IMPACT_LABEL)}</Select></Field>
          <Field label="Urgency"><Select value={f.urgency} onChange={(e) => setF({ ...f, urgency: +e.target.value })}>{levels(IMPACT_LABEL)}</Select></Field>
          <div><span className="mb-1 block text-sm text-muted">Priority</span>{prio && <PriorityBadge p={prio} />}</div>
        </div>
        <Field label="Assignment group" hint="Defaults to Service Desk">
          <Select value={f.assignmentGroupId} onChange={(e) => setF({ ...f, assignmentGroupId: e.target.value, assignedToId: '' })}>
            <option value="">Service Desk (default)</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
        </Field>
        <Field label="Assigned to">
          <Select value={f.assignedToId} onChange={(e) => setF({ ...f, assignedToId: e.target.value })} disabled={!f.assignmentGroupId}>
            <option value="">Unassigned</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
      </div>
      <ErrorMsg error={create.error} />
      <div className="flex gap-2">
        <button className={primaryBtn} disabled={create.isPending}>{create.isPending ? 'Creating…' : 'Create incident'}</button>
        <Link to="/workspace/incidents" className={btnCls}>Cancel</Link>
      </div>
    </form>
  );
}

// ────────────── Edit / work an incident ──────────────
export function IncidentForm() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const q = useQuery<Incident>({ queryKey: ['incident', id], queryFn: () => api(`/incidents/${id}`) });
  const act = useQuery<ActivityItem[]>({ queryKey: ['incident-activity', id], queryFn: () => api(`/incidents/${id}/activity`) });
  const inc = q.data;
  const [draft, setDraft] = useState<Partial<Incident>>({});
  const [trans, setTrans] = useState<string | null>(null);
  const [tf, setTf] = useState({ onHoldReason: '', resolutionCode: '', resolutionNotes: '' });
  const [note, setNote] = useState('');
  const [kind, setKind] = useState<'WORK_NOTE' | 'COMMENT'>('WORK_NOTE');
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { groups, agents } = useGroupsAndAgents(draft.assignmentGroupId ?? inc?.assignmentGroupId);

  useEffect(() => { setDraft({}); setTrans(null); }, [inc?.version, id]);

  const names = useMemo(() => Object.fromEntries([...groups, ...agents].map((o) => [o.id, o.name])), [groups, agents]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['incident', id] }); qc.invalidateQueries({ queryKey: ['incident-activity', id] }); qc.invalidateQueries({ queryKey: ['incidents'] }); };

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api<Incident>(`/incidents/${id}`, { method: 'PATCH', json: { ...patch, version: inc!.version } }),
    onSuccess: (r) => { qc.setQueryData(['incident', id], r); refresh(); setTrans(null); },
  });
  const post = useMutation({
    mutationFn: () => api(`/incidents/${id}/comments`, { method: 'POST', json: { kind, body: note } }),
    onSuccess: () => { setNote(''); refresh(); },
  });

  // keyboard: Ctrl/Cmd+S saves, Ctrl+Enter posts, "n" focuses the note box
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (Object.keys(draft).length && !save.isPending) save.mutate(draft); }
      else if (e.key === 'n' && !(e.target as HTMLElement).matches('input, textarea, select')) { e.preventDefault(); noteRef.current?.focus(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  if (q.isLoading) return <p role="status">Loading…</p>;
  if (q.error || !inc) return <ErrorMsg error={q.error ?? new Error('Not found')} />;

  const v = { ...inc, ...draft } as Incident;
  const dirty = Object.keys(draft).length > 0;
  const set = (p: Partial<Incident>) => setDraft((d) => ({ ...d, ...p }));
  const next = meta?.transitions.filter((t) => t.fromState === inc.state) ?? [];
  const chosen = next.find((t) => t.toState === trans);
  const conflict = save.error instanceof ApiError && save.error.status === 409;
  const ro = inc.state === 'Closed' || inc.state === 'Cancelled';
  const needs = (f: string) => chosen?.requiredFields.includes(f);

  const doTransition = () => {
    const body: Record<string, unknown> = { ...draft, state: trans };
    for (const f of ['onHoldReason', 'resolutionCode', 'resolutionNotes'] as const) if (needs(f)) body[f] = tf[f];
    save.mutate(body);
  };

  return (
    <div>
      <Link to="/workspace/incidents" className="text-sm text-brand underline">← Incidents</Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{inc.number}</h1>
        <StateBadge s={inc.state} /> <PriorityBadge p={inc.priority} />
        <span className="text-sm text-muted">Opened {fmt(inc.openedAt)}{inc.resolvedAt && ` · Resolved ${fmt(inc.resolvedAt)}`}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {!ro && next.map((t) => (
            <button key={t.toState} className={t.toState === 'Resolved' ? primaryBtn : btnCls}
              onClick={() => (t.requiredFields.some((f) => ['onHoldReason', 'resolutionCode', 'resolutionNotes'].includes(f)) ? setTrans(t.toState) : save.mutate({ ...draft, state: t.toState }))}>
              {t.fromState === 'Resolved' && t.toState === 'In Progress' ? 'Reopen' : t.toState === 'In Progress' ? (inc.state === 'On Hold' ? 'Resume' : 'Start work') : t.toState}
            </button>
          ))}
        </div>
      </div>

      {conflict && (
        <div role="alert" className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">
          Someone else changed this incident. <button className="underline" onClick={() => { save.reset(); setDraft({}); refresh(); }}>Reload latest</button> (your unsaved edits will be discarded).
        </div>
      )}
      {!conflict && <div className="mt-3"><ErrorMsg error={save.error} /></div>}

      {chosen && (
        <section className="mt-3 rounded-lg border border-brand bg-surface p-4" aria-label={`Move to ${chosen.toState}`}>
          <h2 className="mb-2 font-medium">Move to “{chosen.toState}”</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {needs('onHoldReason') && <Field label="On hold reason *"><input className={inputCls} autoFocus value={tf.onHoldReason} onChange={(e) => setTf({ ...tf, onHoldReason: e.target.value })} /></Field>}
            {needs('resolutionCode') && (
              <Field label="Resolution code *">
                <Select value={tf.resolutionCode} onChange={(e) => setTf({ ...tf, resolutionCode: e.target.value })} autoFocus>
                  <option value="">Select…</option>{meta?.resolutionCodes.map((c) => <option key={c}>{c}</option>)}
                </Select>
              </Field>
            )}
            {needs('resolutionNotes') && <div className="sm:col-span-2"><Field label="Resolution notes *"><textarea className={inputCls} rows={3} value={tf.resolutionNotes} onChange={(e) => setTf({ ...tf, resolutionNotes: e.target.value })} /></Field></div>}
          </div>
          <div className="mt-3 flex gap-2">
            <button className={primaryBtn} disabled={save.isPending || chosen.requiredFields.some((f) => ['onHoldReason', 'resolutionCode', 'resolutionNotes'].includes(f) && !tf[f as keyof typeof tf]?.trim())} onClick={doTransition}>Confirm</button>
            <button className={btnCls} onClick={() => setTrans(null)}>Cancel</button>
          </div>
        </section>
      )}

      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-label="Details" className="space-y-4">
          <div className="grid gap-4 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Short description"><input className={inputCls} disabled={ro} value={v.shortDescription} onChange={(e) => set({ shortDescription: e.target.value })} /></Field></div>
            <div className="sm:col-span-2"><Field label="Description"><textarea className={inputCls} rows={4} disabled={ro} value={v.description ?? ''} onChange={(e) => set({ description: e.target.value })} /></Field></div>
            <Field label="Caller"><div className="py-1.5 text-sm">{inc.caller.name} <span className="text-muted">· {inc.caller.email}</span></div></Field>
            <Field label="Contact type"><div className="py-1.5 text-sm">{inc.contactType}</div></Field>
            <Field label="Category">
              <Select disabled={ro} value={v.category ?? ''} onChange={(e) => set({ category: e.target.value })}>
                <option value="">—</option>{meta?.categories.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Impact"><Select disabled={ro} value={v.impact} onChange={(e) => set({ impact: +e.target.value })}>{levels(IMPACT_LABEL)}</Select></Field>
              <Field label="Urgency"><Select disabled={ro} value={v.urgency} onChange={(e) => set({ urgency: +e.target.value })}>{levels(IMPACT_LABEL)}</Select></Field>
            </div>
            <Field label="Assignment group">
              <Select disabled={ro} value={v.assignmentGroupId ?? ''} onChange={(e) => set({ assignmentGroupId: e.target.value || null })}>
                <option value="">—</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </Select>
            </Field>
            <Field label="Assigned to">
              <Select disabled={ro} value={draft.assignmentGroupId !== undefined && draft.assignedToId === undefined ? '' : v.assignedToId ?? ''} onChange={(e) => set({ assignedToId: e.target.value || null })}>
                <option value="">Unassigned</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </Field>
            {inc.onHoldReason && <div className="sm:col-span-2"><Field label="On hold reason"><div className="py-1.5 text-sm">{inc.onHoldReason}</div></Field></div>}
            {inc.resolutionCode && (
              <div className="sm:col-span-2 rounded-md bg-bg p-3 text-sm">
                <strong>Resolution:</strong> {inc.resolutionCode}<p className="mt-1 whitespace-pre-wrap">{inc.resolutionNotes}</p>
              </div>
            )}
          </div>
          {!ro && (
            <div className="flex items-center gap-2">
              <button className={primaryBtn} disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>{save.isPending ? 'Saving…' : 'Save'}</button>
              <button className={btnCls} disabled={!dirty} onClick={() => setDraft({})}>Discard</button>
              <span className="text-xs text-muted">Ctrl+S to save · n to add a note</span>
            </div>
          )}
        </section>

        <section aria-label="Activity" className="space-y-4">
          <SlaPanel slas={inc.slas ?? []} />
          {inc.state !== 'Closed' && (
            <form className="rounded-lg border border-border bg-surface p-3" onSubmit={(e) => { e.preventDefault(); if (note.trim()) post.mutate(); }}>
              <div role="tablist" aria-label="Note type" className="mb-2 flex gap-1">
                {([['WORK_NOTE', 'Work note (internal)'], ['COMMENT', 'Customer comment']] as const).map(([k, l]) => (
                  <button type="button" role="tab" key={k} aria-selected={kind === k} onClick={() => setKind(k)}
                    className={`rounded-md px-2.5 py-1 text-sm ${kind === k ? (k === 'WORK_NOTE' ? 'bg-amber-200 text-amber-950' : 'bg-brand text-brand-fg') : 'text-muted hover:bg-bg'}`}>{l}</button>
                ))}
              </div>
              <label className="sr-only" htmlFor="note">{kind === 'WORK_NOTE' ? 'Work note' : 'Customer comment'}</label>
              <textarea id="note" ref={noteRef} className={inputCls} rows={3} value={note} onChange={(e) => setNote(e.target.value)}
                placeholder={kind === 'WORK_NOTE' ? 'Visible to agents only…' : 'Visible to the caller…'}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && note.trim()) post.mutate(); }} />
              <ErrorMsg error={post.error} />
              <div className="mt-2 flex items-center gap-2">
                <button className={primaryBtn} disabled={!note.trim() || post.isPending}>Post</button>
                <span className="text-xs text-muted">Ctrl+Enter</span>
              </div>
            </form>
          )}
          <h2 className="font-medium">Activity</h2>
          <Timeline items={act.data ?? []} names={names} />
        </section>
      </div>
    </div>
  );
}
