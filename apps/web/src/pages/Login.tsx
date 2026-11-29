import { FormEvent, useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, hasRole, User } from '../api';
import { useAuth } from '../auth';
import { MfaEnrol } from '../components/MfaEnrol';

const DEMO = [
  ['End user', 'user1@example.test'],
  ['Agent', 'agent.desk@example.test'],
  ['Manager', 'manager@example.test'],
  ['Admin', 'admin@example.test'],
];

type Stage = { kind: 'password' } | { kind: 'code'; mfaToken: string } | { kind: 'setup'; mfaToken: string };

export function Login() {
  const { user, login, completeMfa, adoptSession } = useAuth();
  const nav = useNavigate();
  const loc = useLocation() as { state?: { from?: string } };
  const [stage, setStage] = useState<Stage>({ kind: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);
  useEffect(() => { api<{ demoAccounts: boolean }>('/auth/config').then((c) => setDemo(c.demoAccounts)).catch(() => setDemo(false)); }, []);

  const home = (u: User) => loc.state?.from ?? (hasRole(u, 'AGENT') ? '/workspace' : '/portal');
  if (user && stage.kind === 'password') return <Navigate to={hasRole(user, 'AGENT') ? '/workspace' : '/portal'} replace />;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await fn(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  const submitPassword = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    const r = await login(email, password);
    if (r.status === 'signed-in') nav(home(r.user), { replace: true });
    else { setStage({ kind: r.status === 'mfa' ? 'code' : 'setup', mfaToken: r.mfaToken }); setPassword(''); }
  }); };

  const submitCode = (e: FormEvent) => { e.preventDefault(); if (stage.kind !== 'code') return; void run(async () => {
    const proof = useRecovery ? { recoveryCode: code.trim() } : { code: code.replace(/\s/g, '') };
    nav(home(await completeMfa(stage.mfaToken, proof)), { replace: true });
  }); };

  const field = 'mt-1 w-full rounded-md border border-border bg-bg px-3 py-2';
  const card = 'w-full max-w-sm rounded-xl border border-border bg-surface p-6 shadow-sm';

  if (stage.kind === 'setup') {
    return (
      <div className="grid min-h-screen place-items-center p-4">
        <div className={`${card} !max-w-lg`}>
          <h1 className="text-xl font-semibold">Set up two-step verification</h1>
          <p className="mb-4 text-sm text-muted">Your role requires it before you can use the platform.</p>
          <MfaEnrol mfaToken={stage.mfaToken} onCancel={() => setStage({ kind: 'password' })}
            onComplete={async ({ accessToken }) => { const u = await adoptSession(accessToken!); nav(home(u), { replace: true }); }} />
        </div>
      </div>
    );
  }

  if (stage.kind === 'code') {
    return (
      <div className="grid min-h-screen place-items-center p-4">
        <form onSubmit={submitCode} className={card}>
          <h1 className="text-xl font-semibold">Two-step verification</h1>
          <p className="mb-4 text-sm text-muted">{useRecovery ? 'Enter one of your recovery codes.' : 'Enter the 6-digit code from your authenticator app.'}</p>
          <label className="block text-sm" htmlFor="otp">{useRecovery ? 'Recovery code' : 'Authentication code'}
            <input id="otp" className={`${field} font-mono tracking-widest`} autoFocus required value={code} autoComplete="one-time-code"
              inputMode={useRecovery ? 'text' : 'numeric'} maxLength={useRecovery ? 20 : 8} onChange={(e) => setCode(e.target.value)} />
          </label>
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <button disabled={busy} className="mt-4 w-full rounded-md bg-brand px-3 py-2 font-medium text-brand-fg disabled:opacity-60">{busy ? 'Checking…' : 'Verify'}</button>
          <div className="mt-3 flex justify-between text-sm">
            <button type="button" className="text-brand underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(''); }}>
              {useRecovery ? 'Use authenticator app' : 'Use a recovery code'}
            </button>
            <button type="button" className="text-muted underline" onClick={() => { setStage({ kind: 'password' }); setCode(''); setError(''); }}>Back</button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="grid min-h-screen place-items-center p-4">
      <form onSubmit={submitPassword} className={card}>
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
        {demo && <div className="mt-5 border-t border-border pt-3 text-xs text-muted">
          <p className="mb-1">Demo accounts (password <code>Passw0rd!</code>):</p>
          <div className="flex flex-wrap gap-1.5">
            {DEMO.map(([label, em]) => (
              <button type="button" key={em} onClick={() => { setEmail(em); setPassword('Passw0rd!'); }}
                className="rounded border border-border px-2 py-1 hover:bg-bg">{label}</button>
            ))}
          </div>
        </div>}
      </form>
    </div>
  );
}
