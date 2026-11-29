import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Role } from '../api';
import { useAuth } from '../auth';
import { btnCls, ErrorMsg, Field, inputCls, primaryBtn, Select } from '../components/ui';
import { Paged } from '../types';

interface UserRow {
  id: string; email: string; name: string; role: Role; active: boolean; department: string | null; mfaEnabled: boolean; mustChangePassword: boolean;
  groups: { id: string; name: string }[];
}
interface Group { id: string; name: string }
/** A password that exists only in this response: shown once, never stored in readable form. */
interface Credential { email: string; name?: string; password: string }

const ROLES: { value: Role; label: string; hint: string }[] = [
  { value: 'END_USER', label: 'End user', hint: 'Raises incidents and requests' },
  { value: 'AGENT', label: 'Agent', hint: 'Works tickets in their groups' },
  { value: 'MANAGER', label: 'Manager', hint: 'Agent plus approvals, rules, all queues' },
  { value: 'ADMIN', label: 'Administrator', hint: 'Everything, including adding people' },
];

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = `data:text/csv;charset=utf-8,${encodeURIComponent(text)}`;
  a.download = name;
  a.click();
}

/** The one-time credentials sheet: copy it or download it, then dismiss. */
function Credentials({ items, onClose }: { items: Credential[]; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const csv = ['email,temporary password', ...items.map((c) => `${c.email},${c.password}`)].join('\n');
  return (
    <section className="mb-5 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-800 dark:bg-amber-950" aria-label="Temporary passwords">
      <h2 className="font-medium">Temporary passwords: shown only now</h2>
      <p className="mt-1">Give each person their password privately. They must choose their own at first sign-in. If you lose one, use <em>Reset password</em>.</p>
      <table className="mt-3 w-full text-left">
        <thead className="text-muted"><tr><th scope="col" className="py-1 pr-4 font-medium">Person</th><th scope="col" className="py-1 font-medium">Temporary password</th></tr></thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.email} className="border-t border-amber-200 dark:border-amber-900">
              <td className="py-1.5 pr-4">{c.name ? <>{c.name} <span className="text-muted">({c.email})</span></> : c.email}</td>
              <td className="py-1.5"><code className="select-all font-mono text-base">{c.password}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex flex-wrap gap-2">
        <button className={btnCls} onClick={async () => { await navigator.clipboard?.writeText(csv); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</button>
        <button className={btnCls} onClick={() => download('temporary-passwords.csv', csv)}>Download CSV</button>
        <button className={primaryBtn} onClick={onClose}>I have passed them on</button>
      </div>
    </section>
  );
}

function GroupPicker({ groups, value, onChange }: { groups: Group[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm text-muted">Assignment groups (the queues they see)</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {groups.map((g) => (
          <label key={g.id} className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={value.includes(g.id)} onChange={() => onChange(value.includes(g.id) ? value.filter((x) => x !== g.id) : [...value, g.id])} />{g.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function RoleSelect({ value, onChange, disabled, label = 'Role' }: { value: Role; onChange: (r: Role) => void; disabled?: boolean; label?: string }) {
  return (
    <Field label={label}>
      <Select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Role)}>
        {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}: {r.hint}</option>)}
      </Select>
    </Field>
  );
}

function AddOne({ groups, onDone, onCredentials }: { groups: Group[]; onDone: () => void; onCredentials: (c: Credential[]) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', email: '', department: '', role: 'END_USER' as Role });
  const [gids, setGids] = useState<string[]>([]);
  const add = useMutation({
    mutationFn: () => api<UserRow & { temporaryPassword?: string }>('/users', { method: 'POST', json: { ...f, department: f.department || undefined, groupIds: gids } }),
    onSuccess: (u) => { qc.invalidateQueries({ queryKey: ['users'] }); onCredentials([{ email: u.email, name: u.name, password: u.temporaryPassword! }]); onDone(); },
  });
  return (
    <form className="mb-5 space-y-3 rounded-lg border border-border bg-surface p-4" aria-label="Add a user" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
      <h2 className="font-medium">Add a person</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name"><input className={inputCls} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email address" hint="Their Gmail, Microsoft or any address. It is their sign-in name."><input className={inputCls} type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <RoleSelect value={f.role} onChange={(role) => setF({ ...f, role })} />
        <Field label="Department (optional)"><input className={inputCls} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>
      </div>
      {(f.role !== 'END_USER') && <GroupPicker groups={groups} value={gids} onChange={setGids} />}
      <ErrorMsg error={add.error} />
      <div className="flex gap-2"><button className={primaryBtn} disabled={add.isPending}>{add.isPending ? 'Adding…' : 'Add person'}</button><button type="button" className={btnCls} onClick={onDone}>Cancel</button></div>
    </form>
  );
}

/** Paste a list: one person per line, "email, name" (optionally ", role, department"). Spreadsheet rows work too. */
function AddMany({ groups, onDone, onCredentials }: { groups: Group[]; onDone: () => void; onCredentials: (c: Credential[]) => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [role, setRole] = useState<Role>('END_USER');
  const [gids, setGids] = useState<string[]>([]);
  const rows = text.split(/\r?\n/).map((l) => l.split(/[,\t;]/).map((c) => c.trim())).filter((c) => c.some(Boolean)).filter((c, i) => !(i === 0 && /^e-?mail$/i.test(c[0])))
    .map((c) => ({ email: c[0], name: c[1] ?? '', ...(c[2] ? { role: c[2] } : {}), ...(c[3] ? { department: c[3] } : {}) }));
  const [report, setReport] = useState<{ created: number; failed: number; results: { row: number; email: string; ok: boolean; temporaryPassword?: string; error?: string }[] } | null>(null);
  const add = useMutation({
    mutationFn: () => api<NonNullable<typeof report>>('/users/bulk', { method: 'POST', json: { users: rows.map((r) => ({ role, ...r, groupIds: gids })) } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['users'] });
      setReport(r);
      const ok = r.results.filter((x) => x.ok && x.temporaryPassword);
      if (ok.length) onCredentials(ok.map((x) => ({ email: x.email, password: x.temporaryPassword! })));
    },
  });
  return (
    <form className="mb-5 space-y-3 rounded-lg border border-border bg-surface p-4" aria-label="Add several users" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
      <h2 className="font-medium">Add several people</h2>
      <Field label="One person per line: email, name" hint="Example: ravi@gmail.com, Ravi Kumar. A third column can set the role and a fourth the department. You can paste straight from a spreadsheet.">
        <textarea className={`${inputCls} font-mono`} rows={7} value={text} onChange={(e) => { setText(e.target.value); setReport(null); }} placeholder={'ravi@gmail.com, Ravi Kumar\nanita@outlook.com, Anita Rao'} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2"><RoleSelect label="Role for everyone (unless a line says otherwise)" value={role} onChange={setRole} /></div>
      {role !== 'END_USER' && <GroupPicker groups={groups} value={gids} onChange={setGids} />}
      <p className="text-sm text-muted" aria-live="polite">{rows.length} {rows.length === 1 ? 'person' : 'people'} ready to add</p>
      <ErrorMsg error={add.error} />
      {report && (
        <div role="status" className="text-sm">
          <p><strong>{report.created}</strong> added{report.failed > 0 && <>, <strong className="text-danger">{report.failed}</strong> need attention:</>}</p>
          {report.failed > 0 && <ul className="mt-1 list-disc pl-5">{report.results.filter((r) => !r.ok).map((r) => <li key={r.row}>Line {r.row} ({r.email || 'no email'}): {r.error}</li>)}</ul>}
        </div>
      )}
      <div className="flex gap-2"><button className={primaryBtn} disabled={add.isPending || !rows.length}>{add.isPending ? 'Adding…' : `Add ${rows.length || ''} ${rows.length === 1 ? 'person' : 'people'}`}</button><button type="button" className={btnCls} onClick={onDone}>Close</button></div>
    </form>
  );
}

function Editor({ u, groups, me, onClose, onCredentials }: { u: UserRow; groups: Group[]; me: string | undefined; onClose: () => void; onCredentials: (c: Credential[]) => void }) {
  const qc = useQueryClient();
  const mine = u.id === me;
  const [f, setF] = useState({ name: u.name, department: u.department ?? '', role: u.role, active: u.active });
  const [gids, setGids] = useState(u.groups.map((g) => g.id));
  const refresh = () => qc.invalidateQueries({ queryKey: ['users'] });
  const save = useMutation({
    mutationFn: async () => {
      await api(`/users/${u.id}`, { method: 'PATCH', json: { name: f.name, department: f.department, role: f.role, active: f.active } });
      await api(`/users/${u.id}/groups`, { method: 'PUT', json: { groupIds: gids } });
    },
    onSuccess: () => { refresh(); onClose(); },
  });
  const pw = useMutation({
    mutationFn: () => api<{ temporaryPassword: string }>(`/users/${u.id}/password-reset`, { method: 'POST' }),
    onSuccess: (r) => { refresh(); onCredentials([{ email: u.email, name: u.name, password: r.temporaryPassword }]); onClose(); },
  });
  const mfa = useMutation({ mutationFn: () => api(`/users/${u.id}/mfa/reset`, { method: 'POST' }), onSuccess: () => { refresh(); onClose(); } });
  return (
    <form className="space-y-3 border-t border-border bg-bg p-4" aria-label={`Edit ${u.name}`} onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name"><input className={inputCls} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Department"><input className={inputCls} value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} /></Field>
        <RoleSelect value={f.role} disabled={mine} onChange={(role) => setF({ ...f, role })} />
        <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} disabled={mine} onChange={(e) => setF({ ...f, active: e.target.checked })} />Can sign in</label>
      </div>
      {mine && <p className="text-xs text-muted">You cannot change your own role or deactivate yourself.</p>}
      <GroupPicker groups={groups} value={gids} onChange={setGids} />
      <ErrorMsg error={save.error ?? pw.error ?? mfa.error} />
      <div className="flex flex-wrap gap-2">
        <button className={primaryBtn} disabled={save.isPending}>Save changes</button>
        <button type="button" className={btnCls} onClick={onClose}>Cancel</button>
        <span className="ml-auto flex gap-2">
          <button type="button" className={btnCls} disabled={pw.isPending} onClick={() => confirm(`Reset the password for ${u.name}? They are signed out everywhere and get a temporary password to change at next sign-in.`) && pw.mutate()}>Reset password</button>
          {u.mfaEnabled && <button type="button" className={btnCls} disabled={mfa.isPending} onClick={() => confirm(`Turn off two-step verification for ${u.name}? They are signed out everywhere.`) && mfa.mutate()}>Reset two-step</button>}
        </span>
      </div>
    </form>
  );
}

export function AdminUsers() {
  const { user: me } = useAuth();
  const [mode, setMode] = useState<'none' | 'one' | 'many'>('none');
  const [editing, setEditing] = useState<string | null>(null);
  const [creds, setCreds] = useState<Credential[] | null>(null);
  const [q, setQ] = useState('');
  const users = useQuery<Paged<UserRow>>({ queryKey: ['users'], queryFn: () => api('/users?pageSize=200') });
  const groups = useQuery<Paged<Group>>({ queryKey: ['groups-all'], queryFn: () => api('/groups?pageSize=100') });
  const g = groups.data?.items ?? [];
  const needle = q.trim().toLowerCase();
  const items = (users.data?.items ?? []).filter((u) => !needle || `${u.name} ${u.email}`.toLowerCase().includes(needle));
  const roleLabel = (r: Role) => ROLES.find((x) => x.value === r)?.label ?? r;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Users <span className="text-muted">({users.data?.total ?? '…'})</span></h1>
        <input aria-label="Search users" className={`${inputCls} !w-60`} placeholder="Search name or email…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="ml-auto flex gap-2">
          <button className={mode === 'one' ? primaryBtn : btnCls} onClick={() => setMode(mode === 'one' ? 'none' : 'one')}>Add a person</button>
          <button className={mode === 'many' ? primaryBtn : btnCls} onClick={() => setMode(mode === 'many' ? 'none' : 'many')}>Add several</button>
        </span>
      </div>
      <p className="mb-4 text-sm text-muted">Nobody can register themselves: every account is added here by an administrator.</p>

      {creds && <Credentials items={creds} onClose={() => setCreds(null)} />}
      {mode === 'one' && <AddOne groups={g} onDone={() => setMode('none')} onCredentials={setCreds} />}
      {mode === 'many' && <AddMany groups={g} onDone={() => setMode('none')} onCredentials={setCreds} />}
      <ErrorMsg error={users.error} />

      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted">
            <tr>{['Name', 'Email', 'Role', 'Groups', 'Status', 'Two-step', ''].map((h, i) => <th key={i} scope="col" className="px-3 py-2 font-medium">{h || <span className="sr-only">Actions</span>}</th>)}</tr>
          </thead>
          <tbody>
            {items.map((u) => (
              <>
                <tr key={u.id} className="border-b border-border last:border-0">
                  <td className="px-3 py-2">{u.name}{u.id === me?.id && <span className="ml-1 text-xs text-muted">(you)</span>}</td>
                  <td className="px-3 py-2">{u.email}</td>
                  <td className="px-3 py-2">{roleLabel(u.role)}</td>
                  <td className="px-3 py-2 text-muted">{u.groups.map((x) => x.name).join(', ') || '—'}</td>
                  <td className="px-3 py-2">{!u.active ? <span className="text-danger">Deactivated</span> : u.mustChangePassword ? <span className="text-amber-700 dark:text-amber-300">Must set password</span> : 'Active'}</td>
                  <td className="px-3 py-2">{u.mfaEnabled ? 'On' : <span className="text-muted">Off</span>}</td>
                  <td className="px-3 py-2"><button className="text-brand underline" aria-expanded={editing === u.id} onClick={() => setEditing(editing === u.id ? null : u.id)}>Edit<span className="sr-only"> {u.name}</span></button></td>
                </tr>
                {editing === u.id && <tr key={`${u.id}-e`}><td colSpan={7} className="p-0"><Editor u={u} groups={g} me={me?.id} onClose={() => setEditing(null)} onCredentials={setCreds} /></td></tr>}
              </>
            ))}
            {users.data && !items.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-muted">No one matches.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
