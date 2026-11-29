import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { btnCls, ErrorMsg, fmt, inputCls, Pager, PriorityBadge, primaryBtn, Select, StateBadge, useDebounced, useMeta } from '../components/ui';
import { SlaBadge, worstSla } from '../components/sla';
import { Incident, Paged, SavedView } from '../types';

const FILTER_KEYS = ['q', 'state', 'priority', 'assignmentGroupId', 'assignedToId', 'category', 'open'] as const;
const BUILTIN: { name: string; filters: Record<string, string>; sort?: string }[] = [
  { name: 'My open incidents', filters: { assignedToId: 'me', open: 'true' } },
  { name: 'Unassigned', filters: { assignedToId: 'unassigned', open: 'true' } },
  { name: 'Critical & high, open', filters: { priority: '1,2', open: 'true' }, sort: 'priority' },
  { name: 'All open', filters: { open: 'true' } },
  { name: 'Resolved', filters: { state: 'Resolved' } },
];
const COLS: [string, string, string?][] = [
  ['number', 'Number', 'number'], ['shortDescription', 'Short description', 'shortDescription'], ['priority', 'Priority', 'priority'],
  ['state', 'State', 'state'], ['sla', 'SLA'], ['category', 'Category'], ['group', 'Group'], ['assignee', 'Assigned to'], ['caller', 'Caller'], ['updatedAt', 'Updated', 'updatedAt'],
];

const SHORTCUTS: [string, string][] = [
  ['j / k', 'Move down / up'], ['Enter', 'Open selected row'], ['x', 'Tick row for bulk actions'], ['/', 'Focus search'],
  ['c', 'New incident'], ['?', 'Toggle this help'], ['Esc', 'Clear selection / close'],
];

export function IncidentList() {
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const { data: meta } = useMeta();
  const searchRef = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState(0);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [help, setHelp] = useState(false);
  const [search, setSearch] = useState(sp.get('q') ?? '');
  const dq = useDebounced(search);

  const set = useCallback((patch: Record<string, string | null>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) (v ? n.set(k, v) : n.delete(k));
    if (!('page' in patch)) n.delete('page');
    setSp(n, { replace: true });
  }, [sp, setSp]);

  useEffect(() => { if ((sp.get('q') ?? '') !== dq) set({ q: dq || null }); /* eslint-disable-next-line */ }, [dq]);

  // first visit: default to my open work
  useEffect(() => { if (![...sp.keys()].length) setSp({ open: 'true' }, { replace: true }); /* eslint-disable-next-line */ }, []);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    for (const k of [...FILTER_KEYS, 'sort', 'page'] as const) if (sp.get(k)) p.set(k, sp.get(k)!);
    p.set('pageSize', '25');
    return p.toString();
  }, [sp]);

  const list = useQuery<Paged<Incident>>({ queryKey: ['incidents', query], queryFn: () => api(`/incidents?${query}`), placeholderData: (d) => d });
  const groups = useQuery<Paged<{ id: string; name: string }>>({ queryKey: ['groups-all'], queryFn: () => api('/groups?pageSize=100') });
  const views = useQuery<SavedView[]>({ queryKey: ['views'], queryFn: () => api('/views?entity=Incident') });
  const rows = list.data?.items ?? [];

  useEffect(() => { setCursor(0); setChecked(new Set()); }, [query]);

  const bulk = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api('/incidents/bulk', { method: 'POST', json: { ids: [...checked], patch } }),
    onSuccess: (r: { succeeded: number; failed: number; results: { ok: boolean; error?: string }[] }) => {
      setBulkMsg(`${r.succeeded} updated${r.failed ? `, ${r.failed} failed: ${r.results.find((x) => !x.ok)?.error}` : ''}`);
      setChecked(new Set());
      qc.invalidateQueries({ queryKey: ['incidents'] });
    },
  });
  const [bulkMsg, setBulkMsg] = useState('');
  const pool = useQuery<Paged<{ id: string; name: string }>>({
    queryKey: ['agents'], queryFn: () => api('/users?pageSize=100&role=AGENT'), enabled: checked.size > 0,
  });

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) { if (e.key === 'Escape') (t as HTMLElement).blur(); return; }
      if (e.key === 'j') setCursor((c) => Math.min(c + 1, rows.length - 1));
      else if (e.key === 'k') setCursor((c) => Math.max(c - 1, 0));
      else if (e.key === 'Enter' && rows[cursor]) nav(`/workspace/incidents/${rows[cursor].number}`);
      else if (e.key === 'x' && rows[cursor]) toggle(rows[cursor].id);
      else if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === 'c') nav('/workspace/incidents/new');
      else if (e.key === '?') setHelp((h) => !h);
      else if (e.key === 'Escape') { setHelp(false); setChecked(new Set()); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const toggle = (id: string) => setChecked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const sort = sp.get('sort') ?? '';
  const sortBy = (f: string) => set({ sort: sort === f ? `-${f}` : sort === `-${f}` ? null : f });

  const applyView = (name: string) => {
    const v = [...BUILTIN.map((b) => ({ ...b, sort: b.sort ?? null })), ...(views.data ?? [])].find((x) => x.name === name);
    if (!v) return;
    const n = new URLSearchParams(v.filters as Record<string, string>);
    if (v.sort) n.set('sort', v.sort);
    setSearch(n.get('q') ?? '');
    setSp(n, { replace: true });
  };
  const saveView = useMutation({
    mutationFn: (p: { name: string; scope: 'personal' | 'global' }) =>
      api('/views', { method: 'POST', json: { ...p, entity: 'Incident', filters: Object.fromEntries(FILTER_KEYS.filter((k) => sp.get(k)).map((k) => [k, sp.get(k)])), sort: sort || undefined } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['views'] }),
  });
  const delView = useMutation({ mutationFn: (id: string) => api(`/views/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['views'] }) });

  const allChecked = rows.length > 0 && rows.every((r) => checked.has(r.id));
  const activeFilters = FILTER_KEYS.filter((k) => sp.get(k) && k !== 'open').length + (sp.get('open') === 'true' ? 0 : 1);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-xl font-semibold">Incidents</h1>
        <Select aria-label="Saved views" className="!w-auto" value="" onChange={(e) => applyView(e.target.value)}>
          <option value="">Views…</option>
          <optgroup label="Standard">{BUILTIN.map((b) => <option key={b.name}>{b.name}</option>)}</optgroup>
          {!!views.data?.length && <optgroup label="Saved">{views.data.map((v) => <option key={v.id}>{v.name}</option>)}</optgroup>}
        </Select>
        <button className={btnCls} onClick={() => {
          const name = prompt('Name for this view?');
          if (name) saveView.mutate({ name, scope: 'personal' });
        }}>Save view</button>
        {user?.role !== 'AGENT' && <button className={btnCls} onClick={() => { const n = prompt('Name for the shared view?'); if (n) saveView.mutate({ name: n, scope: 'global' }); }}>Share view</button>}
        <div className="ml-auto flex gap-2">
          <button className={btnCls} onClick={() => setHelp(true)} aria-label="Keyboard shortcuts">?</button>
          <Link to="/workspace/incidents/new" className={primaryBtn}>New incident</Link>
        </div>
      </div>

      {!!views.data?.filter((v) => v.ownerId === user?.id).length && (
        <div className="mt-2 flex flex-wrap gap-1 text-xs text-muted">
          My views:
          {views.data.filter((v) => v.ownerId === user?.id).map((v) => (
            <span key={v.id} className="rounded-full border border-border px-2 py-0.5">
              <button className="hover:underline" onClick={() => applyView(v.name)}>{v.name}</button>
              <button aria-label={`Delete view ${v.name}`} className="ml-1 hover:text-danger" onClick={() => confirm(`Delete view "${v.name}"?`) && delView.mutate(v.id)}>×</button>
            </span>
          ))}
        </div>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-6" role="search" aria-label="Filter incidents">
        <input ref={searchRef} className={`${inputCls} lg:col-span-2`} placeholder="Search number or text  ( / )" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <Select aria-label="State" value={sp.get('open') === 'true' ? '__open' : sp.get('state') ?? ''}
          onChange={(e) => e.target.value === '__open' ? set({ open: 'true', state: null }) : set({ open: null, state: e.target.value || null })}>
          <option value="__open">Open</option><option value="">All states</option>
          {meta?.states.map((s) => <option key={s}>{s}</option>)}
        </Select>
        <Select aria-label="Priority" value={sp.get('priority') ?? ''} onChange={(e) => set({ priority: e.target.value || null })}>
          <option value="">Any priority</option><option value="1">P1 Critical</option><option value="2">P2 High</option><option value="3">P3 Moderate</option><option value="4">P4 Low</option><option value="1,2">P1–P2</option>
        </Select>
        <Select aria-label="Assignment group" value={sp.get('assignmentGroupId') ?? ''} onChange={(e) => set({ assignmentGroupId: e.target.value || null })}>
          <option value="">Any group</option>{groups.data?.items.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </Select>
        <Select aria-label="Assigned to" value={sp.get('assignedToId') ?? ''} onChange={(e) => set({ assignedToId: e.target.value || null })}>
          <option value="">Anyone</option><option value="me">Me</option><option value="unassigned">Unassigned</option>
        </Select>
      </div>
      {activeFilters > 0 && <button className="mt-1 text-xs text-brand underline" onClick={() => { setSearch(''); setSp({ open: 'true' }, { replace: true }); }}>Reset filters</button>}

      {checked.size > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-brand bg-surface p-2 text-sm" role="region" aria-label="Bulk actions">
          <strong>{checked.size} selected</strong>
          <button className={btnCls} disabled={bulk.isPending} onClick={() => bulk.mutate({ assignedToId: user!.id })}>Assign to me</button>
          <Select aria-label="Assign to…" className="!w-auto" value="" onChange={(e) => e.target.value && bulk.mutate({ assignedToId: e.target.value })}>
            <option value="">Assign to…</option>{pool.data?.items.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
          <Select aria-label="Move to group" className="!w-auto" value="" onChange={(e) => e.target.value && bulk.mutate({ assignmentGroupId: e.target.value })}>
            <option value="">Move to group…</option>{groups.data?.items.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
          <Select aria-label="Set state" className="!w-auto" value="" onChange={(e) => e.target.value && bulk.mutate({ state: e.target.value })}>
            <option value="">Set state…</option><option>In Progress</option><option>Closed</option><option>Cancelled</option>
          </Select>
          <button className={btnCls} onClick={() => setChecked(new Set())}>Clear</button>
          <ErrorMsg error={bulk.error} />
        </div>
      )}
      {bulkMsg && <p role="status" className="mt-2 text-sm text-muted">{bulkMsg} <button className="underline" onClick={() => setBulkMsg('')}>dismiss</button></p>}

      <div className={`mt-3 overflow-x-auto rounded-lg border border-border bg-surface ${list.isFetching ? 'opacity-80' : ''}`}>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted">
            <tr>
              <th className="w-8 px-3 py-2"><input type="checkbox" aria-label="Select all" checked={allChecked} onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map((r) => r.id)))} /></th>
              {COLS.map(([k, label, sortKey]) => (
                <th key={k} scope="col" className="whitespace-nowrap px-3 py-2 font-medium"
                  aria-sort={sortKey && sort.replace('-', '') === sortKey ? (sort.startsWith('-') ? 'descending' : 'ascending') : undefined}>
                  {sortKey ? <button className="hover:text-fg" onClick={() => sortBy(sortKey)}>{label}{sort === sortKey ? ' ▲' : sort === `-${sortKey}` ? ' ▼' : ''}</button> : label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={11} className="px-3 py-6 text-center text-muted">Loading…</td></tr>}
            {rows.map((r, idx) => (
              <tr key={r.id} aria-selected={idx === cursor} onClick={() => setCursor(idx)}
                className={`border-b border-border last:border-0 hover:bg-bg ${idx === cursor ? 'bg-bg outline outline-2 -outline-offset-2 outline-brand' : ''}`}>
                <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${r.number}`} checked={checked.has(r.id)} onChange={() => toggle(r.id)} /></td>
                <td className="whitespace-nowrap px-3 py-2"><Link className="text-brand underline" to={`/workspace/incidents/${r.number}`}>{r.number}</Link></td>
                <td className="max-w-xs truncate px-3 py-2" title={r.shortDescription}>{r.shortDescription}</td>
                <td className="px-3 py-2"><PriorityBadge p={r.priority} /></td>
                <td className="px-3 py-2"><StateBadge s={r.state} /></td>
                <td className="px-3 py-2"><SlaBadge sla={worstSla(r.slas)} /></td>
                <td className="px-3 py-2">{r.category ?? '—'}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.assignmentGroup?.name ?? '—'}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.assignedTo?.name ?? <span className="text-muted">Unassigned</span>}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.caller.name}</td>
                <td className="whitespace-nowrap px-3 py-2 text-muted">{fmt(r.updatedAt)}</td>
              </tr>
            ))}
            {list.data && !rows.length && <tr><td colSpan={11} className="px-3 py-8 text-center text-muted">No incidents match these filters.</td></tr>}
          </tbody>
        </table>
      </div>
      <ErrorMsg error={list.error} />
      {list.data && <Pager page={list.data.page} pages={list.data.pages} total={list.data.total} onPage={(p) => set({ page: String(p) })} />}

      {help && (
        <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-4" onClick={() => setHelp(false)}>
          <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="mb-3 font-semibold">Keyboard shortcuts</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              {SHORTCUTS.map(([k, d]) => (<div key={k} className="contents"><dt className="font-mono text-brand">{k}</dt><dd>{d}</dd></div>))}
            </dl>
            <button className={`${btnCls} mt-4`} onClick={() => setHelp(false)} autoFocus>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
