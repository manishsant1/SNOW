import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

function Table({ head, rows }: { head: string[]; rows: (string | number | null)[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-border text-muted">
          <tr>{head.map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border last:border-0">
              {r.map((c, j) => <td key={j} className="px-3 py-2">{c ?? '—'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminUsers() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ['users'], queryFn: () => api('/users?pageSize=100') });
  const reset = useMutation({
    mutationFn: (id: string) => api(`/users/${id}/mfa/reset`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });
  if (isLoading) return <p role="status">Loading…</p>;
  if (error) return <p role="alert">{(error as Error).message}</p>;
  return (
    <>
      <h1 className="mb-4 text-xl font-semibold">Users <span className="text-muted">({data.total})</span></h1>
      {reset.error && <p role="alert" className="mb-2 text-sm text-danger">{(reset.error as Error).message}</p>}
      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-border text-muted">
            <tr>{['Name', 'Email', 'Role', 'Department', 'Active', 'Two-step'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {data.items.map((u: any) => (
              <tr key={u.id} className="border-b border-border last:border-0">
                <td className="px-3 py-2">{u.name}</td>
                <td className="px-3 py-2">{u.email}</td>
                <td className="px-3 py-2">{u.role}</td>
                <td className="px-3 py-2">{u.department ?? '—'}</td>
                <td className="px-3 py-2">{u.active ? 'Yes' : 'No'}</td>
                <td className="px-3 py-2">
                  {u.mfaEnabled ? (
                    <>On <button className="ml-2 text-danger underline" disabled={reset.isPending}
                      onClick={() => confirm(`Reset two-step verification for ${u.name}? They are signed out everywhere and can sign in with their password alone until they set it up again.`) && reset.mutate(u.id)}>Reset</button></>
                  ) : <span className="text-muted">Off</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function AdminGroups() {
  const { data, isLoading, error } = useQuery({ queryKey: ['groups'], queryFn: () => api('/groups?pageSize=100') });
  if (isLoading) return <p role="status">Loading…</p>;
  if (error) return <p role="alert">{(error as Error).message}</p>;
  return (
    <>
      <h1 className="mb-4 text-xl font-semibold">Assignment groups <span className="text-muted">({data.total})</span></h1>
      <Table head={['Group', 'Description', 'Members']}
        rows={data.items.map((g: any) => [g.name, g.description, g._count.members])} />
    </>
  );
}
