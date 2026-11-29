import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, hasRole } from '../api';
import { useAuth } from '../auth';
import { timeAgo } from './ui';
import { AppNotification, Paged } from '../types';

export function NotificationBell() {
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { data } = useQuery<Paged<AppNotification> & { unreadCount: number }>({
    queryKey: ['notifications'], queryFn: () => api('/notifications?pageSize=15'), refetchInterval: 20_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const read = useMutation({ mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: () => api('/notifications/read-all', { method: 'POST' }), onSuccess: refresh });

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const unread = data?.unreadCount ?? 0;
  const agent = hasRole(user, 'AGENT');
  const target = (n: AppNotification) => {
    const no = n.taskNumber ?? '';
    if (n.templateKey === 'approval.requested') return agent ? '/workspace/approvals' : '/portal/approvals';
    if (no.startsWith('SCTASK')) return `/workspace/tasks/${no}`;
    if (no.startsWith('REQ') || no.startsWith('RITM')) return agent ? `/workspace/requests/${no}` : `/portal/requests/${no}`;
    if (no) return agent ? `/workspace/incidents/${no}` : `/portal/tickets/${no}`;
    return agent ? '/workspace/incidents' : '/portal';
  };
  const go = (n: AppNotification) => {
    if (!n.readAt) read.mutate(n.id);
    setOpen(false);
    nav(target(n));
  };

  return (
    <div className="relative" ref={box}>
      <button aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-expanded={open} aria-haspopup="true"
        onClick={() => setOpen((o) => !o)} className="relative rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-bg">
        <span aria-hidden>🔔</span>
        {unread > 0 && <span className="absolute -right-1.5 -top-1.5 min-w-5 rounded-full bg-danger px-1 text-center text-xs font-semibold text-bg">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-80 max-w-[90vw] rounded-lg border border-border bg-surface shadow-lg" role="region" aria-label="Notifications">
          <div className="flex items-center justify-between border-b border-border px-3 py-2 text-sm">
            <strong>Notifications</strong>
            <button className="text-brand underline disabled:opacity-50" disabled={!unread} onClick={() => readAll.mutate()}>Mark all read</button>
          </div>
          <ul className="max-h-96 overflow-auto">
            {!data?.items.length && <li className="px-3 py-6 text-center text-sm text-muted">Nothing yet.</li>}
            {data?.items.map((n) => (
              <li key={n.id} className="border-b border-border last:border-0">
                <button onClick={() => go(n)} className={`block w-full px-3 py-2 text-left text-sm hover:bg-bg ${n.readAt ? 'text-muted' : ''}`}>
                  <span className="flex items-start gap-2">
                    {!n.readAt && <span aria-label="unread" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" />}
                    <span className="min-w-0">
                      <span className={`block truncate ${n.readAt ? '' : 'font-medium text-fg'}`}>{n.subject}</span>
                      <span className="block truncate text-xs">{n.body}</span>
                      <span className="text-xs text-muted">{timeAgo(n.createdAt)}</span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
