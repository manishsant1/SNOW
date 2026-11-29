import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, hasRole } from '../api';
import { useAuth } from '../auth';
import { btnCls, ErrorMsg, Field, fmt, inputCls, primaryBtn, Select } from '../components/ui';
import { Rule } from '../types';

interface RuleMeta {
  triggers: string[]; operators: string[]; actionTypes: string[]; settableFields: string[]; recipients: string[];
  templates: string[]; groups: { id: string; name: string }[]; fields: string[];
}
interface CondRow { field: string; op: string; value: string }

const NO_VALUE = ['is_empty', 'not_empty', 'changed'];
const LIST_OPS = ['in', 'nin'];
const scalar = (s: string): unknown => (s === 'true' ? true : s === 'false' ? false : s !== '' && !isNaN(Number(s)) ? Number(s) : s);
const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v));

function rowsOf(c: any): { mode: 'all' | 'any'; rows: CondRow[] } | null {
  if (!c || !Object.keys(c).length) return { mode: 'all', rows: [] };
  const leaf = (x: any) => x && typeof x.field === 'string' && typeof x.op === 'string' && !('all' in x) && !('any' in x) && !('not' in x);
  const toRow = (x: any): CondRow => ({ field: x.field, op: x.op, value: show(x.value) });
  if (leaf(c)) return { mode: 'all', rows: [toRow(c)] };
  const list = c.all ?? c.any;
  if (Array.isArray(list) && list.every(leaf) && Object.keys(c).length === 1) return { mode: c.all ? 'all' : 'any', rows: list.map(toRow) };
  return null; // nested: edit as JSON
}
function condOf(mode: 'all' | 'any', rows: CondRow[]) {
  const list = rows.filter((r) => r.field).map((r) => ({
    field: r.field, op: r.op,
    ...(NO_VALUE.includes(r.op) ? {} : { value: LIST_OPS.includes(r.op) ? r.value.split(',').map((s) => scalar(s.trim())).filter((x) => x !== '') : scalar(r.value.trim()) }),
  }));
  return list.length ? { [mode]: list } : {};
}

const summarize = (c: any): string => {
  if (!c || !Object.keys(c).length) return 'always';
  if (c.all || c.any) return (c.all ?? c.any).map(summarize).join(c.all ? ' AND ' : ' OR ');
  if (c.not) return `NOT (${summarize(c.not)})`;
  return `${c.field} ${c.op}${c.value !== undefined ? ' ' + show(c.value) : ''}`;
};
const actionSummary = (a: any) =>
  ({ set_field: `set ${a.field} = ${a.value}`, assign_group: `group → ${a.group}`, assign_user: `assign → ${a.user}`, assign_least_loaded: 'assign least loaded agent',
     notify: `notify ${show(a.to)} (${a.template})`, add_work_note: 'add work note', escalate: 'escalate' } as Record<string, string>)[a.type] ?? a.type;

// ───────────── editor ─────────────
function ActionEditor({ a, onChange, meta }: { a: any; onChange: (a: any) => void; meta: RuleMeta }) {
  const set = (p: object) => onChange({ ...a, ...p });
  const toggle = (k: string, r: string) => set({ [k]: (a[k] ?? []).includes(r) ? a[k].filter((x: string) => x !== r) : [...(a[k] ?? []), r] });
  const groupSel = (k: string, opt?: string) => (
    <Select aria-label="Group" value={a[k] ?? ''} onChange={(e) => set({ [k]: e.target.value || undefined })}>
      <option value="">{opt ?? 'Select group…'}</option>{meta.groups.map((g) => <option key={g.id}>{g.name}</option>)}
    </Select>
  );
  const recips = (k: string) => (
    <fieldset className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
      <legend className="sr-only">Recipients</legend>
      {meta.recipients.map((r) => <label key={r} className="flex items-center gap-1"><input type="checkbox" checked={(a[k] ?? []).includes(r)} onChange={() => toggle(k, r)} />{r.replace(/_/g, ' ')}</label>)}
    </fieldset>
  );
  const tpl = (
    <Select aria-label="Template" value={a.template ?? ''} onChange={(e) => set({ template: e.target.value })}>
      <option value="">Template…</option>{meta.templates.map((t) => <option key={t}>{t}</option>)}
    </Select>
  );
  switch (a.type) {
    case 'set_field':
      return <div className="grid gap-2 sm:grid-cols-2">
        <Select aria-label="Field" value={a.field ?? ''} onChange={(e) => set({ field: e.target.value })}><option value="">Field…</option>{meta.settableFields.map((f) => <option key={f}>{f}</option>)}</Select>
        <input aria-label="Value" className={inputCls} placeholder="Value (group name / user email for assignment fields)" value={show(a.value)} onChange={(e) => set({ value: scalar(e.target.value) })} />
      </div>;
    case 'assign_group': return groupSel('group');
    case 'assign_user': return <input aria-label="User email" className={inputCls} placeholder="agent@example.test" value={a.user ?? ''} onChange={(e) => set({ user: e.target.value })} />;
    case 'assign_least_loaded': return groupSel('group', "Ticket's current group");
    case 'add_work_note': return <textarea aria-label="Note" className={inputCls} rows={2} placeholder="Supports {{task.number}}, {{sla.name}} …" value={a.body ?? ''} onChange={(e) => set({ body: e.target.value })} />;
    case 'notify': return <div className="space-y-2">{tpl}{recips('to')}<label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={!!a.includeActor} onChange={(e) => set({ includeActor: e.target.checked })} />Also notify the person who triggered it</label></div>;
    case 'escalate': return <div className="space-y-2">
      <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={a.raisePriority !== false} onChange={(e) => set({ raisePriority: e.target.checked })} />Raise priority by one level</label>
      {groupSel('group', 'Keep current group')}
      <textarea aria-label="Work note" className={inputCls} rows={2} placeholder="Work note to add (optional)" value={a.note ?? ''} onChange={(e) => set({ note: e.target.value })} />
      {tpl}{recips('notify')}
    </div>;
  }
  return null;
}

function Editor({ rule, meta, canEdit, onDone }: { rule: Rule | null; meta: RuleMeta; canEdit: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const initial = rowsOf(rule?.conditions ?? {});
  const [f, setF] = useState({ name: rule?.name ?? '', description: rule?.description ?? '', triggerEvent: rule?.triggerEvent ?? 'task.created', kind: rule?.kind ?? 'INCIDENT', order: rule?.order ?? 100, active: rule?.active ?? true });
  const [mode, setMode] = useState<'all' | 'any'>(initial?.mode ?? 'all');
  const [rows, setRows] = useState<CondRow[]>(initial?.rows ?? []);
  const [actions, setActions] = useState<any[]>(rule?.actions ?? []);
  const [json, setJson] = useState<string | null>(initial ? null : JSON.stringify({ conditions: rule!.conditions, actions: rule!.actions }, null, 2));
  const [err, setErr] = useState<string>('');
  const [testNo, setTestNo] = useState('');
  const [testRes, setTestRes] = useState('');
  const ex = useQuery<{ id: string; status: string; detail: string | null; at: string; taskId: string | null }[]>({
    queryKey: ['rule-exec', rule?.id], queryFn: () => api(`/rules/${rule!.id}/executions`), enabled: !!rule,
  });

  const save = useMutation({
    mutationFn: () => {
      let conditions: unknown, acts: unknown;
      if (json !== null) { try { ({ conditions, actions: acts } = JSON.parse(json)); } catch (e) { throw new Error(`Invalid JSON: ${(e as Error).message}`); } }
      else { conditions = condOf(mode, rows); acts = actions; }
      const body = { ...f, kind: f.kind || null, order: Number(f.order), conditions, actions: acts };
      return rule ? api(`/rules/${rule.id}`, { method: 'PATCH', json: body }) : api('/rules', { method: 'POST', json: body });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rules'] }); onDone(); },
    onError: (e: Error) => setErr(e.message),
  });
  const runTest = async () => {
    setTestRes('');
    try {
      const t = await api<{ id: string }>(`/incidents/${testNo.trim().toUpperCase()}`);
      const r = await api<{ matched: boolean }>(`/rules/${rule!.id}/test`, { method: 'POST', json: { taskId: t.id } });
      setTestRes(r.matched ? `✔ ${testNo.toUpperCase()} matches the conditions right now` : `✖ ${testNo.toUpperCase()} does not match`);
    } catch (e) { setTestRes((e as Error).message); }
  };
  const ro = !canEdit;

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); setErr(''); save.mutate(); }}>
      <div className="flex items-center gap-2">
        <button type="button" className={btnCls} onClick={onDone}>← Rules</button>
        <h1 className="text-xl font-semibold">{rule ? (ro ? 'View rule' : 'Edit rule') : 'New rule'}</h1>
      </div>
      <fieldset disabled={ro} className="space-y-4">
        <div className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2">
          <Field label="Name"><input className={inputCls} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="When this happens…">
            <Select value={f.triggerEvent} onChange={(e) => setF({ ...f, triggerEvent: e.target.value })}>{meta.triggers.map((t) => <option key={t}>{t}</option>)}</Select>
          </Field>
          <div className="sm:col-span-2"><Field label="Description"><input className={inputCls} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
          <Field label="Applies to"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="INCIDENT">Incidents</option><option value="">Any record type</option></Select></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Order" hint="Lower runs first"><input className={inputCls} type="number" value={f.order} onChange={(e) => setF({ ...f, order: +e.target.value })} /></Field>
            <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Active</label>
          </div>
        </div>

        {json !== null ? (
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="mb-2 text-sm text-muted">Advanced mode (this rule uses nested conditions). Edit the JSON directly.</p>
            <textarea aria-label="Rule JSON" className={`${inputCls} font-mono`} rows={16} value={json} onChange={(e) => setJson(e.target.value)} />
          </div>
        ) : (
          <>
            <section className="rounded-lg border border-border bg-surface p-4" aria-label="Conditions">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h2 className="font-medium">If…</h2>
                <Select aria-label="Match mode" className="!w-auto" value={mode} onChange={(e) => setMode(e.target.value as 'all' | 'any')}><option value="all">all of these match</option><option value="any">any of these match</option></Select>
                {!rows.length && <span className="text-sm text-muted">No conditions: runs every time.</span>}
              </div>
              <datalist id="fields">{meta.fields.map((x) => <option key={x} value={x} />)}</datalist>
              <ul className="space-y-2">
                {rows.map((r, i) => (
                  <li key={i} className="grid gap-2 sm:grid-cols-[2fr_1fr_2fr_auto]">
                    <input aria-label="Field" list="fields" className={inputCls} value={r.field} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))} placeholder="field" />
                    <Select aria-label="Operator" value={r.op} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)))}>{meta.operators.map((o) => <option key={o}>{o}</option>)}</Select>
                    <input aria-label="Value" className={inputCls} disabled={NO_VALUE.includes(r.op)} placeholder={LIST_OPS.includes(r.op) ? 'a, b, c' : 'value'} value={NO_VALUE.includes(r.op) ? '' : r.value} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
                    <button type="button" className={btnCls} aria-label="Remove condition" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
                  </li>
                ))}
              </ul>
              <button type="button" className={`${btnCls} mt-2`} onClick={() => setRows([...rows, { field: '', op: 'eq', value: '' }])}>+ Add condition</button>
            </section>

            <section className="rounded-lg border border-border bg-surface p-4" aria-label="Actions">
              <h2 className="mb-2 font-medium">Then…</h2>
              <ol className="space-y-3">
                {actions.map((a, i) => (
                  <li key={i} className="rounded-md border border-border p-3">
                    <div className="mb-2 flex items-center gap-2">
                      <span className="text-sm text-muted">{i + 1}.</span>
                      <Select aria-label="Action type" className="!w-auto" value={a.type} onChange={(e) => setActions(actions.map((x, j) => (j === i ? { type: e.target.value } : x)))}>{meta.actionTypes.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}</Select>
                      <button type="button" className={`${btnCls} ml-auto`} aria-label="Remove action" onClick={() => setActions(actions.filter((_, j) => j !== i))}>✕</button>
                    </div>
                    <ActionEditor a={a} meta={meta} onChange={(n) => setActions(actions.map((x, j) => (j === i ? n : x)))} />
                  </li>
                ))}
              </ol>
              <button type="button" className={`${btnCls} mt-2`} onClick={() => setActions([...actions, { type: 'notify', to: ['assignee'] }])}>+ Add action</button>
            </section>
          </>
        )}
      </fieldset>

      <ErrorMsg error={err ? new Error(err) : null} />
      <div className="flex flex-wrap items-center gap-2">
        {!ro && <button className={primaryBtn} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save rule'}</button>}
        {!ro && json === null && <button type="button" className={btnCls} onClick={() => setJson(JSON.stringify({ conditions: condOf(mode, rows), actions }, null, 2))}>Edit as JSON</button>}
      </div>

      {rule && (
        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Test and history">
          <h2 className="mb-2 font-medium">Test against a ticket</h2>
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Incident number" className={`${inputCls} !w-48`} placeholder="INC0000001" value={testNo} onChange={(e) => setTestNo(e.target.value)} />
            <button type="button" className={btnCls} disabled={!testNo.trim()} onClick={runTest}>Check conditions</button>
            <span role="status" className="text-sm">{testRes}</span>
          </div>
          <h2 className="mb-1 mt-4 font-medium">Recent runs</h2>
          {!ex.data?.length ? <p className="text-sm text-muted">This rule has not run yet.</p> : (
            <ul className="space-y-1 text-sm">{ex.data.map((r) => <li key={r.id}><span className="text-muted">{fmt(r.at)}</span> · {r.status === 'ok' ? '✔' : '✖'} {r.detail}</li>)}</ul>
          )}
        </section>
      )}
    </form>
  );
}

// ───────────── list ─────────────
export function AdminRules() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const canEdit = hasRole(user, 'ADMIN');
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const rules = useQuery<Rule[]>({ queryKey: ['rules'], queryFn: () => api('/rules') });
  const meta = useQuery<RuleMeta>({ queryKey: ['rules-meta'], queryFn: () => api('/rules/meta') });
  const toggle = useMutation({ mutationFn: (r: Rule) => api(`/rules/${r.id}`, { method: 'PATCH', json: { active: !r.active } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['rules'] }) });
  const del = useMutation({ mutationFn: (r: Rule) => api(`/rules/${r.id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['rules'] }) });

  if (editing && meta.data) return <Editor key={editing === 'new' ? 'new' : editing.id} rule={editing === 'new' ? null : editing} meta={meta.data} canEdit={canEdit} onDone={() => setEditing(null)} />;
  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <h1 className="text-xl font-semibold">Automation rules</h1>
        <p className="text-sm text-muted">When <em>X</em> happens, if <em>Y</em>, then <em>Z</em>.</p>
        {canEdit && <button className={`${primaryBtn} ml-auto`} onClick={() => setEditing('new')}>New rule</button>}
      </div>
      <ErrorMsg error={rules.error ?? meta.error ?? toggle.error ?? del.error} />
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted"><tr>{['On', 'Rule', 'When', 'If', 'Then', 'Runs', ''].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {rules.data?.map((r) => (
              <tr key={r.id} className="border-b border-border align-top last:border-0">
                <td className="px-3 py-2"><input type="checkbox" aria-label={`${r.name} active`} checked={r.active} disabled={!canEdit} onChange={() => toggle.mutate(r)} /></td>
                <td className="px-3 py-2"><div className="font-medium">{r.name}</div><div className="text-xs text-muted">{r.description}</div></td>
                <td className="whitespace-nowrap px-3 py-2">{r.triggerEvent}</td>
                <td className="max-w-xs px-3 py-2 text-muted">{summarize(r.conditions)}</td>
                <td className="max-w-xs px-3 py-2 text-muted">{r.actions.map(actionSummary).join(' → ')}</td>
                <td className="px-3 py-2">{r._count?.executions ?? 0}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <button className="text-brand underline" onClick={() => setEditing(r)}>{canEdit ? 'Edit' : 'View'}</button>
                  {canEdit && <button className="ml-3 text-danger underline" onClick={() => confirm(`Delete rule "${r.name}"?`) && del.mutate(r)}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
