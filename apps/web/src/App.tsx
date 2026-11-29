import { ReactNode, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { hasRole, Role } from './api';
import { useAuth } from './auth';
import { AdminGroups } from './pages/Admin';
import { AdminUsers } from './pages/AdminUsers';
import { Login } from './pages/Login';
import { Security } from './pages/Security';
import { PasswordForm } from './components/PasswordForm';
import { NotificationBell } from './components/NotificationBell';
import { AdminRules } from './pages/AdminRules';
import { AdminCatalog } from './pages/AdminCatalog';
import { Approvals, PortalCatalog, PortalCatalogItem, RequestDetail } from './pages/PortalCatalog';
import { RequestList, TaskDetail, TaskList } from './pages/WorkspaceCatalog';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { AdminNotifications, AdminSla } from './pages/AdminConfig';
import { PortalHome, PortalNewIncident, PortalTicket } from './pages/Portal';
import { IncidentList } from './pages/IncidentList';
import { IncidentForm, NewIncident } from './pages/IncidentForm';

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* ignore */ }
  }, [dark]);
  return (
    <button
      onClick={() => setDark((d) => !d)}
      aria-label={`Switch to ${dark ? 'light' : 'dark'} mode`}
      className="rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-bg"
    >
      {dark ? '☀ Light' : '☾ Dark'}
    </button>
  );
}

const navCls = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-1.5 text-sm ${isActive ? 'bg-brand text-brand-fg' : 'text-muted hover:bg-bg hover:text-fg'}`;

function ApprovalsLink({ to }: { to: string }) {
  const { data } = useQuery<{ count: number }>({ queryKey: ['approval-count'], queryFn: () => api('/approvals/count'), refetchInterval: 30_000 });
  return (
    <NavLink to={to} className={navCls}>
      Approvals{!!data?.count && <span className="ml-1.5 rounded-full bg-danger px-1.5 text-xs font-semibold text-bg" aria-label={`${data.count} waiting`}>{data.count}</span>}
    </NavLink>
  );
}

function Shell({ area }: { area: 'portal' | 'workspace' }) {
  const { user, logout } = useAuth();
  const nav = useNavigate();
  const isAgent = hasRole(user, 'AGENT');
  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:p-2">
        Skip to content
      </a>
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-2.5">
          <Link to="/" className="font-semibold">ITSM <span className="text-muted font-normal">{area === 'portal' ? 'Self-Service' : 'Agent Workspace'}</span></Link>
          <nav aria-label="Main" className="flex gap-1">
            {area === 'portal' ? (
              <>
                <NavLink to="/portal" end className={navCls}>Home</NavLink>
                <NavLink to="/portal/catalog" className={navCls}>Catalog</NavLink>
                <ApprovalsLink to="/portal/approvals" />
              </>
            ) : (
              <>
                <NavLink to="/workspace/incidents" className={navCls}>Incidents</NavLink>
                <NavLink to="/workspace/requests" className={navCls}>Requests</NavLink>
                <NavLink to="/workspace/tasks" className={navCls}>Tasks</NavLink>
                <ApprovalsLink to="/workspace/approvals" />
                {hasRole(user, 'MANAGER') && <NavLink to="/workspace/admin/rules" className={navCls}>Rules</NavLink>}
                <NavLink to="/workspace/admin/sla" className={navCls}>SLAs</NavLink>
                {hasRole(user, 'ADMIN') && <NavLink to="/workspace/admin/catalog" className={navCls}>Catalog</NavLink>}
                {hasRole(user, 'ADMIN') && <NavLink to="/workspace/admin/notifications" className={navCls}>Notifications</NavLink>}
                {hasRole(user, 'ADMIN') && <NavLink to="/workspace/admin/users" className={navCls}>Users</NavLink>}
                {hasRole(user, 'ADMIN') && <NavLink to="/workspace/admin/groups" className={navCls}>Groups</NavLink>}
              </>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {isAgent && (
              <Link to={area === 'portal' ? '/workspace' : '/portal'} className="rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-bg">
                {area === 'portal' ? 'Agent workspace →' : '← Self-service portal'}
              </Link>
            )}
            <NotificationBell />
            <ThemeToggle />
            <Link to={area === 'portal' ? '/portal/security' : '/workspace/security'} className="rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-bg">Security</Link>
            <span className="hidden text-sm text-muted sm:inline">{user?.name} · {user?.role}</span>
            <button
              onClick={async () => { await logout(); nav('/login'); }}
              className="rounded-md border border-border px-2.5 py-1.5 text-sm hover:bg-bg"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-7xl px-4 py-6"><Outlet /></main>
    </div>
  );
}

function RequireRole({ min, children }: { min: Role; children?: ReactNode }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="p-8 text-muted" role="status">Loading…</div>;
  if (!user) return <Navigate to="/login" state={{ from: loc.pathname }} replace />;
  if (user.mustChangePassword) {
    return (
      <div className="grid min-h-screen place-items-center p-4">
        <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 shadow-sm">
          <h1 className="mb-3 text-xl font-semibold">Choose a new password</h1>
          <PasswordForm forced />
        </div>
      </div>
    );
  }
  if (!hasRole(user, min)) {
    return (
      <div className="mx-auto mt-24 max-w-md rounded-lg border border-border bg-surface p-6 text-center">
        <h1 className="text-lg font-semibold">Access denied</h1>
        <p className="mt-1 text-muted">Your role ({user.role}) cannot view this page.</p>
        <Link className="mt-4 inline-block text-brand underline" to="/portal">Go to self-service portal</Link>
      </div>
    );
  }
  return <>{children ?? <Outlet />}</>;
}

function Landing() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={hasRole(user, 'AGENT') ? '/workspace' : '/portal'} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/" element={<Landing />} />
      <Route element={<RequireRole min="END_USER" />}>
        <Route element={<Shell area="portal" />}>
          <Route path="/portal" element={<PortalHome />} />
          <Route path="/portal/incidents/new" element={<PortalNewIncident />} />
          <Route path="/portal/tickets/:id" element={<PortalTicket />} />
          <Route path="/portal/catalog" element={<PortalCatalog />} />
          <Route path="/portal/catalog/:id" element={<PortalCatalogItem />} />
          <Route path="/portal/requests/:id" element={<RequestDetail area="portal" />} />
          <Route path="/portal/approvals" element={<Approvals />} />
          <Route path="/portal/security" element={<Security />} />
        </Route>
      </Route>
      <Route element={<RequireRole min="AGENT" />}>
        <Route element={<Shell area="workspace" />}>
          <Route path="/workspace" element={<Navigate to="/workspace/incidents" replace />} />
          <Route path="/workspace/incidents" element={<IncidentList />} />
          <Route path="/workspace/incidents/new" element={<NewIncident />} />
          <Route path="/workspace/incidents/:id" element={<IncidentForm />} />
          <Route path="/workspace/requests" element={<RequestList />} />
          <Route path="/workspace/requests/:id" element={<RequestDetail area="workspace" />} />
          <Route path="/workspace/tasks" element={<TaskList />} />
          <Route path="/workspace/tasks/:id" element={<TaskDetail />} />
          <Route path="/workspace/approvals" element={<Approvals />} />
          <Route path="/workspace/security" element={<Security />} />
          <Route path="/workspace/admin/sla" element={<AdminSla />} />
          <Route element={<RequireRole min="MANAGER" />}>
            <Route path="/workspace/admin/rules" element={<AdminRules />} />
          </Route>
          <Route element={<RequireRole min="ADMIN" />}>
            <Route path="/workspace/admin/notifications" element={<AdminNotifications />} />
            <Route path="/workspace/admin/catalog" element={<AdminCatalog />} />
            <Route path="/workspace/admin/users" element={<AdminUsers />} />
            <Route path="/workspace/admin/groups" element={<AdminGroups />} />
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
