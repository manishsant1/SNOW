import { FormEvent, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { hasRole } from '../api';
import { useAuth } from '../auth';

const DEMO = [
  ['End user', 'user1@example.test'],
  ['Agent', 'agent.desk@example.test'],
  ['Manager', 'manager@example.test'],
  ['Admin', 'admin@example.test'],
];

export function Login() {
  const { user, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={hasRole(user, 'AGENT') ? '/workspace' : '/portal'} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const me = await login(email, password);
      nav(loc.state?.from ?? (hasRole(me, 'AGENT') ? '/workspace' : '/portal'), { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const field = 'mt-1 w-full rounded-md border border-border bg-bg px-3 py-2';
  return (
    <div className="grid min-h-screen place-items-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Sign in</h1>
        <p className="mb-4 text-sm text-muted">ITSM Platform</p>
        <label className="block text-sm">Email
          <input className={field} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="mt-3 block text-sm">Password
          <input className={field} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <button disabled={busy} className="mt-4 w-full rounded-md bg-brand px-3 py-2 font-medium text-brand-fg disabled:opacity-60">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="mt-5 border-t border-border pt-3 text-xs text-muted">
          <p className="mb-1">Demo accounts (password <code>Passw0rd!</code>):</p>
          <div className="flex flex-wrap gap-1.5">
            {DEMO.map(([label, em]) => (
              <button type="button" key={em} onClick={() => { setEmail(em); setPassword('Passw0rd!'); }}
                className="rounded border border-border px-2 py-1 hover:bg-bg">{label}</button>
            ))}
          </div>
        </div>
      </form>
    </div>
  );
}
