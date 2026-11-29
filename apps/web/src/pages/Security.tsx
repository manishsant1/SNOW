import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { MfaEnrol } from '../components/MfaEnrol';
import { PasswordForm } from '../components/PasswordForm';
import { btnCls, ErrorMsg, fmt, inputCls, primaryBtn } from '../components/ui';

interface Status { enabled: boolean; enrolledAt: string | null; requiredByPolicy: boolean; recoveryCodesRemaining: number }

interface Device { id: string; userAgent: string | null; ip: string | null; signedInAt: string; lastActiveAt: string; current: boolean }

/** "Chrome on Windows" from a raw user-agent string (good enough for a recognisable label). */
function describeDevice(ua: string | null) {
  if (!ua) return 'Unknown device';
  const browser = ua.includes('Edg/') ? 'Edge' : ua.includes('Firefox/') ? 'Firefox' : ua.includes('Chrome/') ? 'Chrome' : ua.includes('Safari/') ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'unknown system';
  return browser + ' on ' + os;
}

function Devices() {
  const qc = useQueryClient();
  const { data, error } = useQuery<Device[]>({ queryKey: ['sessions'], queryFn: () => api('/auth/sessions') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['sessions'] });
  const revoke = useMutation({ mutationFn: (id: string) => api('/auth/sessions/' + id, { method: 'DELETE' }), onSuccess: refresh });
  const others = useMutation({ mutationFn: () => api('/auth/sessions/revoke-others', { method: 'POST' }), onSuccess: refresh });
  return (
    <section className="rounded-lg border border-border bg-surface p-5" aria-labelledby="dev-h">
      <h2 id="dev-h" className="text-lg font-semibold">Signed-in devices</h2>
      <p className="mt-1 text-sm text-muted">Where your account is signed in. If you do not recognise one, sign it out and change your password.</p>
      <ErrorMsg error={error ?? revoke.error ?? others.error} />
      <ul className="mt-3 divide-y divide-border">
        {data?.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{describeDevice(d.userAgent)}{d.current && <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-900 dark:bg-green-950 dark:text-green-200">This device</span>}</div>
              <div className="text-xs text-muted">{d.ip ?? 'unknown address'} · signed in {fmt(d.signedInAt)} · last active {fmt(d.lastActiveAt)}</div>
            </div>
            {!d.current && <button className={btnCls} disabled={revoke.isPending} onClick={() => revoke.mutate(d.id)}>Sign out</button>}
          </li>
        ))}
      </ul>
      {(data?.length ?? 0) > 1 && <button className={btnCls + ' mt-3'} disabled={others.isPending} onClick={() => others.mutate()}>Sign out all other devices</button>}
    </section>
  );
}

/** Account security: two-step verification (authenticator app) with recovery codes. */
export function Security() {
  const qc = useQueryClient();
  const { refreshUser } = useAuth();
  const { data, isLoading, error } = useQuery<Status>({ queryKey: ['mfa-status'], queryFn: () => api('/auth/mfa/status') });
  const [mode, setMode] = useState<'view' | 'enrol' | 'disable' | 'regen'>('view');
  const [password, setPassword] = useState('');
  const [proof, setProof] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const refresh = async () => { await qc.invalidateQueries({ queryKey: ['mfa-status'] }); await refreshUser(); };
  const body = () => (recovery ? { recoveryCode: proof.trim() } : { code: proof.replace(/\s/g, '') });
  const reset = () => { setMode('view'); setPassword(''); setProof(''); setRecovery(false); };

  const disable = useMutation({
    mutationFn: () => api('/auth/mfa/disable', { method: 'POST', json: { password, ...body() } }),
    onSuccess: async () => { reset(); await refresh(); },
  });
  const regen = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { method: 'POST', json: body() }),
    onSuccess: async (r) => { setNewCodes(r.recoveryCodes); reset(); await refresh(); },
  });

  const proofField = (
    <div>
      <label htmlFor="proof" className="mb-1 block text-sm text-muted">{recovery ? 'Recovery code' : 'Code from your authenticator app'}</label>
      <input id="proof" className={`${inputCls} !w-56 font-mono tracking-widest`} required value={proof} autoComplete="one-time-code"
        inputMode={recovery ? 'text' : 'numeric'} maxLength={recovery ? 20 : 8} onChange={(e) => setProof(e.target.value)} />
      <button type="button" className="ml-3 text-sm text-brand underline" onClick={() => { setRecovery(!recovery); setProof(''); }}>
        {recovery ? 'Use authenticator code' : 'Use a recovery code'}
      </button>
    </div>
  );

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-2xl font-semibold">Security</h1>
      <ErrorMsg error={error} />
      {isLoading && <p role="status">Loading…</p>}

      {data && (
        <section className="rounded-lg border border-border bg-surface p-5" aria-labelledby="mfa-h">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="mfa-h" className="text-lg font-semibold">Two-step verification</h2>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${data.enabled ? 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200' : 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200'}`}>
              {data.enabled ? 'On' : 'Off'}
            </span>
          </div>
          <p className="mt-1 text-sm text-muted">
            {data.enabled
              ? `Signing in needs your password and a code from your authenticator app. Turned on ${fmt(data.enrolledAt)}.`
              : 'Add a second step to sign-in: a 6-digit code from an authenticator app on your phone. Even if your password is stolen, an attacker cannot sign in.'}
            {data.requiredByPolicy && ' Your role is required to use it.'}
          </p>

          {mode === 'view' && !data.enabled && <button className={`${primaryBtn} mt-4`} onClick={() => setMode('enrol')}>Turn on</button>}
          {mode === 'enrol' && (
            <div className="mt-4 border-t border-border pt-4">
              <MfaEnrol onCancel={reset} onComplete={async () => { reset(); await refresh(); }} />
            </div>
          )}

          {data.enabled && mode === 'view' && (
            <div className="mt-4 space-y-3">
              <p className="text-sm">Recovery codes left: <strong>{data.recoveryCodesRemaining}</strong> of 10{data.recoveryCodesRemaining <= 2 && <span className="text-danger"> — generate new ones soon</span>}</p>
              <div className="flex flex-wrap gap-2">
                <button className={btnCls} onClick={() => setMode('regen')}>Generate new recovery codes</button>
                {!data.requiredByPolicy && <button className={btnCls} onClick={() => setMode('disable')}>Turn off</button>}
              </div>
            </div>
          )}

          {mode === 'regen' && (
            <form className="mt-4 space-y-3 border-t border-border pt-4" onSubmit={(e: FormEvent) => { e.preventDefault(); regen.mutate(); }}>
              <p className="text-sm text-muted">New codes replace the old ones. Confirm with a code first.</p>
              {proofField}
              <ErrorMsg error={regen.error} />
              <div className="flex gap-2"><button className={primaryBtn} disabled={regen.isPending}>Generate</button><button type="button" className={btnCls} onClick={reset}>Cancel</button></div>
            </form>
          )}

          {mode === 'disable' && (
            <form className="mt-4 space-y-3 border-t border-border pt-4" onSubmit={(e: FormEvent) => { e.preventDefault(); disable.mutate(); }}>
              <p className="text-sm text-muted">Turning this off makes your account easier to take over. Confirm with your password and a code.</p>
              <div>
                <label htmlFor="pw" className="mb-1 block text-sm text-muted">Password</label>
                <input id="pw" type="password" className={`${inputCls} !w-56`} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              {proofField}
              <ErrorMsg error={disable.error} />
              <div className="flex gap-2"><button className={primaryBtn} disabled={disable.isPending}>Turn off</button><button type="button" className={btnCls} onClick={reset}>Cancel</button></div>
            </form>
          )}
        </section>
      )}

      <section className="rounded-lg border border-border bg-surface p-5" aria-labelledby="pw-h">
        <h2 id="pw-h" className="mb-3 text-lg font-semibold">Password</h2>
        <PasswordForm />
      </section>

      <Devices />

      {newCodes && (
        <section className="rounded-lg border border-border bg-surface p-5" aria-label="New recovery codes">
          <h2 className="text-lg font-semibold">Your new recovery codes</h2>
          <p className="text-sm text-muted">The old codes no longer work. Each new code works once. They are shown only now.</p>
          <ul className="mt-2 grid grid-cols-2 gap-1 rounded-md border border-border bg-bg p-3 font-mono text-sm">{newCodes.map((c) => <li key={c}>{c}</li>)}</ul>
          <button className={`${btnCls} mt-3`} onClick={() => setNewCodes(null)}>I have saved them</button>
        </section>
      )}
    </div>
  );
}
