import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Answers, DynamicForm, initialAnswers } from '../components/DynamicForm';
import { btnCls, ErrorMsg, Field, inputCls, primaryBtn, Select } from '../components/ui';
import { FormFieldDef, Paged } from '../types';

interface AdminItem {
  id: string; categoryId: string; name: string; shortDescription: string; description: string | null; icon: string | null; active: boolean;
  formSchema: FormFieldDef[]; approvalPolicy: { steps: Step[] }; fulfillmentTemplate: { tasks: TaskDef[] };
  category?: { name: string }; _count?: { requests: number };
}
interface Step { name: string; type: 'requester_manager' | 'group' | 'user'; group?: string; user?: string; fallbackGroup?: string; when?: any }
interface TaskDef { name: string; description?: string; group: string; stage: number }

const TYPES: FormFieldDef['type'][] = ['text', 'textarea', 'number', 'select', 'multiselect', 'checkbox', 'date', 'email'];
const LEAF_OPS = ['eq', 'neq', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'contains', 'is_empty', 'not_empty'];
const NO_VAL = ['is_empty', 'not_empty'];
const scalar = (s: string): unknown => (s === 'true' ? true : s === 'false' ? false : s !== '' && !isNaN(Number(s)) ? Number(s) : s);
const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === undefined ? '' : String(v));
const isLeaf = (c: any) => c && typeof c.field === 'string' && !c.all && !c.any && !c.not;

/** "only if <field> <op> <value>" for one simple condition. */
function WhenEditor({ value, keys, onChange, label }: { value: any; keys: string[]; onChange: (c: any) => void; label: string }) {
  if (value && !isLeaf(value)) return <p className="text-xs text-muted">{label}: advanced condition (kept as is)</p>;
  const c = value ?? { field: '', op: 'eq', value: '' };
  const set = (p: object) => {
    const n = { ...c, ...p };
    const val = NO_VAL.includes(n.op) ? undefined : ['in', 'nin'].includes(n.op) ? (Array.isArray(n.value) ? n.value : String(n.value ?? '').split(',').map((x: string) => scalar(x.trim())).filter((x) => x !== '')) : n.value;
    onChange(n.field ? { field: n.field, op: n.op, ...(val !== undefined ? { value: val } : {}) } : undefined);
    return n;
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">{label}</span>
      <Select aria-label="Condition field" className="!w-40" value={c.field} onChange={(e) => set({ field: e.target.value })}><option value="">(always)</option>{keys.map((k) => <option key={k}>{k}</option>)}</Select>
      {c.field && <>
        <Select aria-label="Operator" className="!w-28" value={c.op} onChange={(e) => set({ op: e.target.value })}>{LEAF_OPS.map((o) => <option key={o}>{o}</option>)}</Select>
        {!NO_VAL.includes(c.op) && <input aria-label="Value" className={`${inputCls} !w-44`} value={show(c.value)} placeholder={['in', 'nin'].includes(c.op) ? 'a, b, c' : 'value'} onChange={(e) => set({ value: ['in', 'nin'].includes(c.op) ? e.target.value : scalar(e.target.value) })} />}
      </>}
    </div>
  );
}

function Editor({ item, onDone }: { item: AdminItem | null; onDone: () => void }) {
  const qc = useQueryClient();
  const cats = useQuery<{ id: string; name: string }[]>({ queryKey: ['admin-cats'], queryFn: () => api('/catalog/categories') });
  const groups = useQuery<Paged<{ id: string; name: string }>>({ queryKey: ['groups-all'], queryFn: () => api('/groups?pageSize=100') });
  const [f, setF] = useState({ name: item?.name ?? '', shortDescription: item?.shortDescription ?? '', description: item?.description ?? '', icon: item?.icon ?? '', categoryId: item?.categoryId ?? '', active: item?.active ?? true });
  const [fields, setFields] = useState<FormFieldDef[]>(item?.formSchema ?? []);
  const [steps, setSteps] = useState<Step[]>(item?.approvalPolicy?.steps ?? []);
  const [tasks, setTasks] = useState<TaskDef[]>(item?.fulfillmentTemplate?.tasks ?? []);
  const [errs, setErrs] = useState<string[]>([]);
  const [preview, setPreview] = useState<Answers>({});
  const gnames = groups.data?.items.map((g) => g.name) ?? [];
  const keys = fields.map((x) => x.key).filter(Boolean);

  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, categoryId: f.categoryId || cats.data?.[0]?.id, formSchema: fields, approvalPolicy: { steps }, fulfillmentTemplate: { tasks } };
      return item ? api(`/catalog/items/${item.id}`, { method: 'PATCH', json: body }) : api('/catalog/items', { method: 'POST', json: body });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-items'] }); qc.invalidateQueries({ queryKey: ['catalog'] }); onDone(); },
    onError: (e: Error) => setErrs(e.message.split('; ')),
  });
  const mv = <T,>(arr: T[], set: (a: T[]) => void, i: number, d: number) => { const n = [...arr]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; set(n); };
  const upd = <T,>(arr: T[], set: (a: T[]) => void, i: number, p: Partial<T>) => set(arr.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const groupSel = (v: string | undefined, on: (s: string) => void, ph = 'Group…') => (
    <Select aria-label="Group" value={v ?? ''} onChange={(e) => on(e.target.value)}><option value="">{ph}</option>{gnames.map((g) => <option key={g}>{g}</option>)}</Select>
  );

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); setErrs([]); save.mutate(); }}>
      <div className="flex items-center gap-2">
        <button type="button" className={btnCls} onClick={onDone}>← Items</button>
        <h1 className="text-xl font-semibold">{item ? `Edit “${item.name}”` : 'New catalog item'}</h1>
      </div>

      <section className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2" aria-label="Basics">
        <Field label="Name"><input className={inputCls} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Category">
          <Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">{cats.data?.[0]?.name ?? 'Select…'} (default)</option>{cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
        <div className="sm:col-span-2"><Field label="Short description"><input className={inputCls} required value={f.shortDescription} onChange={(e) => setF({ ...f, shortDescription: e.target.value })} /></Field></div>
        <div className="sm:col-span-2"><Field label="Long description"><textarea className={inputCls} rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
        <Field label="Icon (emoji)"><input className={`${inputCls} !w-24`} value={f.icon} onChange={(e) => setF({ ...f, icon: e.target.value })} /></Field>
        <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Available to order</label>
      </section>

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <section className="rounded-lg border border-border bg-surface p-4" aria-label="Form fields">
          <h2 className="mb-2 font-medium">Form fields</h2>
          <ol className="space-y-3">
            {fields.map((x, i) => (
              <li key={i} className="rounded-md border border-border p-3">
                <div className="grid gap-2 sm:grid-cols-[1fr_1fr_8rem]">
                  <input aria-label="Label" className={inputCls} placeholder="Label" value={x.label} onChange={(e) => upd(fields, setFields, i, { label: e.target.value, ...(x.key ? {} : { key: e.target.value.replace(/[^a-zA-Z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^./, (c) => c.toLowerCase()) }) })} />
                  <input aria-label="Key" className={`${inputCls} font-mono`} placeholder="key" value={x.key} onChange={(e) => upd(fields, setFields, i, { key: e.target.value })} />
                  <Select aria-label="Type" value={x.type} onChange={(e) => upd(fields, setFields, i, { type: e.target.value as FormFieldDef['type'] })}>{TYPES.map((t) => <option key={t}>{t}</option>)}</Select>
                </div>
                {['select', 'multiselect'].includes(x.type) && (
                  <input aria-label="Options" className={`${inputCls} mt-2`} placeholder="Options, comma separated" value={(x.options ?? []).join(', ')} onChange={(e) => upd(fields, setFields, i, { options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
                )}
                <input aria-label="Help text" className={`${inputCls} mt-2`} placeholder="Help text (optional)" value={x.help ?? ''} onChange={(e) => upd(fields, setFields, i, { help: e.target.value || undefined })} />
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={!!x.required} onChange={(e) => upd(fields, setFields, i, { required: e.target.checked })} />Required</label>
                  <WhenEditor label="Show only if" value={x.visibleWhen} keys={fields.slice(0, i).map((y) => y.key).filter(Boolean)} onChange={(c) => upd(fields, setFields, i, { visibleWhen: c })} />
                  <span className="ml-auto flex gap-1">
                    <button type="button" className={btnCls} aria-label="Move up" onClick={() => mv(fields, setFields, i, -1)}>↑</button>
                    <button type="button" className={btnCls} aria-label="Move down" onClick={() => mv(fields, setFields, i, 1)}>↓</button>
                    <button type="button" className={btnCls} aria-label="Remove field" onClick={() => setFields(fields.filter((_, j) => j !== i))}>✕</button>
                  </span>
                </div>
              </li>
            ))}
          </ol>
          <button type="button" className={`${btnCls} mt-3`} onClick={() => setFields([...fields, { key: '', label: '', type: 'text' }])}>+ Add field</button>
        </section>

        <section className="rounded-lg border border-dashed border-border p-4" aria-label="Preview">
          <h2 className="mb-2 font-medium">Live preview</h2>
          {fields.length ? <DynamicForm schema={fields.filter((x) => x.key)} values={{ ...initialAnswers(fields), ...preview }} onChange={setPreview} /> : <p className="text-sm text-muted">Add a field to see the form.</p>}
        </section>
      </div>

      <section className="rounded-lg border border-border bg-surface p-4" aria-label="Approvals">
        <h2 className="font-medium">Approvals <span className="text-sm font-normal text-muted">(in order; each step must approve)</span></h2>
        <ol className="mt-2 space-y-3">
          {steps.map((s, i) => (
            <li key={i} className="space-y-2 rounded-md border border-border p-3">
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr]">
                <input aria-label="Step name" className={inputCls} placeholder="Step name" value={s.name} onChange={(e) => upd(steps, setSteps, i, { name: e.target.value })} />
                <Select aria-label="Approver type" value={s.type} onChange={(e) => upd(steps, setSteps, i, { type: e.target.value as Step['type'] })}>
                  <option value="requester_manager">Requester's manager</option><option value="group">Any member of a group</option><option value="user">A specific person</option>
                </Select>
                {s.type === 'group' && groupSel(s.group, (g) => upd(steps, setSteps, i, { group: g }))}
                {s.type === 'user' && <input aria-label="Approver email" className={inputCls} placeholder="approver@example.test" value={s.user ?? ''} onChange={(e) => upd(steps, setSteps, i, { user: e.target.value })} />}
                {s.type === 'requester_manager' && groupSel(s.fallbackGroup, (g) => upd(steps, setSteps, i, { fallbackGroup: g || undefined }), 'No manager → Service Desk')}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <WhenEditor label="Only if" value={s.when} keys={keys} onChange={(c) => upd(steps, setSteps, i, { when: c })} />
                <span className="ml-auto flex gap-1">
                  <button type="button" className={btnCls} aria-label="Move up" onClick={() => mv(steps, setSteps, i, -1)}>↑</button>
                  <button type="button" className={btnCls} aria-label="Move down" onClick={() => mv(steps, setSteps, i, 1)}>↓</button>
                  <button type="button" className={btnCls} aria-label="Remove step" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>✕</button>
                </span>
              </div>
            </li>
          ))}
        </ol>
        {!steps.length && <p className="mt-2 text-sm text-muted">No approval: requests start fulfillment immediately.</p>}
        <button type="button" className={`${btnCls} mt-3`} onClick={() => setSteps([...steps, { name: '', type: 'requester_manager' }])}>+ Add approval step</button>
      </section>

      <section className="rounded-lg border border-border bg-surface p-4" aria-label="Fulfillment">
        <h2 className="font-medium">Fulfillment tasks <span className="text-sm font-normal text-muted">(all tasks of step N finish before step N+1 opens)</span></h2>
        <p className="text-xs text-muted">Use {'{{variables.fieldKey}}'} and {'{{requester.name}}'} in names and descriptions.</p>
        <ol className="mt-2 space-y-3">
          {tasks.map((t, i) => (
            <li key={i} className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-[4rem_2fr_1fr_auto]">
              <input aria-label="Step number" type="number" min={1} className={inputCls} value={t.stage} onChange={(e) => upd(tasks, setTasks, i, { stage: +e.target.value })} />
              <input aria-label="Task name" className={inputCls} placeholder="Task name" value={t.name} onChange={(e) => upd(tasks, setTasks, i, { name: e.target.value })} />
              {groupSel(t.group, (g) => upd(tasks, setTasks, i, { group: g }), 'Assign to group…')}
              <button type="button" className={btnCls} aria-label="Remove task" onClick={() => setTasks(tasks.filter((_, j) => j !== i))}>✕</button>
              <input aria-label="Task description" className={`${inputCls} sm:col-span-4`} placeholder="Instructions (optional)" value={t.description ?? ''} onChange={(e) => upd(tasks, setTasks, i, { description: e.target.value || undefined })} />
            </li>
          ))}
        </ol>
        <button type="button" className={`${btnCls} mt-3`} onClick={() => setTasks([...tasks, { name: '', group: '', stage: Math.max(1, ...tasks.map((t) => t.stage)) }])}>+ Add task</button>
      </section>

      {!!errs.length && <ul role="alert" className="list-disc space-y-0.5 rounded-md border border-red-300 bg-red-50 py-2 pl-7 pr-3 text-sm text-danger dark:border-red-800 dark:bg-red-950">{errs.map((e) => <li key={e}>{e}</li>)}</ul>}
      <div className="flex gap-2"><button className={primaryBtn} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save item'}</button><button type="button" className={btnCls} onClick={onDone}>Cancel</button></div>
    </form>
  );
}

export function AdminCatalog() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<AdminItem | 'new' | null>(null);
  const [cat, setCat] = useState('');
  const items = useQuery<AdminItem[]>({ queryKey: ['admin-items'], queryFn: () => api('/catalog/admin/items') });
  const toggle = useMutation({ mutationFn: (i: AdminItem) => api(`/catalog/items/${i.id}`, { method: 'PATCH', json: { active: !i.active } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-items'] }) });
  const del = useMutation({ mutationFn: (i: AdminItem) => api(`/catalog/items/${i.id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-items'] }) });
  const addCat = useMutation({ mutationFn: () => api('/catalog/categories', { method: 'POST', json: { name: cat } }), onSuccess: () => { setCat(''); qc.invalidateQueries({ queryKey: ['admin-cats'] }); } });

  if (editing) return <Editor key={editing === 'new' ? 'new' : editing.id} item={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Service catalog</h1>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (cat.trim().length > 1) addCat.mutate(); }}>
          <input aria-label="New category" className={`${inputCls} !w-48`} placeholder="New category…" value={cat} onChange={(e) => setCat(e.target.value)} />
          <button className={btnCls} disabled={cat.trim().length < 2}>Add category</button>
        </form>
        <button className={`${primaryBtn} ml-auto`} onClick={() => setEditing('new')}>New item</button>
      </div>
      <ErrorMsg error={items.error ?? toggle.error ?? del.error ?? addCat.error} />
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted"><tr>{['Item', 'Category', 'Fields', 'Approvals', 'Tasks', 'Orders', 'Active', ''].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {items.data?.map((i) => (
              <tr key={i.id} className="border-b border-border last:border-0">
                <td className="px-3 py-2 font-medium"><span aria-hidden>{i.icon}</span> {i.name}</td>
                <td className="px-3 py-2">{i.category?.name}</td>
                <td className="px-3 py-2">{i.formSchema.length}</td>
                <td className="px-3 py-2">{i.approvalPolicy.steps?.length ?? 0}</td>
                <td className="px-3 py-2">{i.fulfillmentTemplate.tasks?.length ?? 0}</td>
                <td className="px-3 py-2">{i._count?.requests ?? 0}</td>
                <td className="px-3 py-2"><input type="checkbox" aria-label={`${i.name} active`} checked={i.active} onChange={() => toggle.mutate(i)} /></td>
                <td className="whitespace-nowrap px-3 py-2">
                  <button className="text-brand underline" onClick={() => setEditing(i)}>Edit</button>
                  <button className="ml-3 text-danger underline" onClick={() => confirm(i._count?.requests ? `“${i.name}” has been ordered, so it will be retired (hidden), not deleted. Continue?` : `Delete “${i.name}”?`) && del.mutate(i)}>{i._count?.requests ? 'Retire' : 'Delete'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
