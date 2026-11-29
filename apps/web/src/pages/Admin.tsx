import { useQuery } from '@tanstack/react-query';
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
