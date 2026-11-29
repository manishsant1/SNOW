import { FormEvent, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { ErrorMsg, inputCls, primaryBtn } from './ui';

/**
 * Change your own password. Also the only thing a user can do while an administrator has forced a change.
 * The server signs every other device out and returns a fresh session for this one.
 */
export function PasswordForm({ forced = false, onDone }: { forced?: boolean; onDone?: () => void }) {
  const { adoptSession } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () => api<{ accessToken: string }>('/auth/password', { method: 'POST', json: { currentPassword: current, newPassword: next } }),
    onSuccess: async (r) => { await adoptSession(r.accessToken); setCurrent(''); setNext(''); setAgain(''); onDone?.(); },
  });
  const mismatch = again.length > 0 && next !== again;
  const submit = (e: FormEvent) => { e.preventDefault(); if (!mismatch) change.mutate(); };

  return (
    <form className="space-y-3" onSubmit={submit} aria-label="Change password">
      {forced && <p className="text-sm text-muted">An administrator set a temporary password for you. Choose your own to continue.</p>}
      <div>
        <label htmlFor="pw-current" className="mb-1 block text-sm text-muted">{forced ? 'Temporary password' : 'Current password'}</label>
        <input id="pw-current" type="password" className={`${inputCls} !w-72`} autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div>
        <label htmlFor="pw-new" className="mb-1 block text-sm text-muted">New password</label>
        <input id="pw-new" type="password" className={`${inputCls} !w-72`} autoComplete="new-password" required aria-describedby="pw-hint" value={next} onChange={(e) => setNext(e.target.value)} />
        <p id="pw-hint" className="mt-1 text-xs text-muted">At least 12 characters. A few unrelated words is easier to remember than symbols. Avoid common words and your name or email.</p>
      </div>
      <div>
        <label htmlFor="pw-again" className="mb-1 block text-sm text-muted">Repeat new password</label>
        <input id="pw-again" type="password" className={`${inputCls} !w-72`} autoComplete="new-password" required aria-invalid={mismatch || undefined} value={again} onChange={(e) => setAgain(e.target.value)} />
        {mismatch && <p role="alert" className="mt-1 text-xs text-danger">The two passwords do not match.</p>}
      </div>
      <ErrorMsg error={change.error} />
      {change.isSuccess && !forced && <p role="status" className="text-sm text-green-700 dark:text-green-300">Password changed. Your other devices were signed out.</p>}
      <button className={primaryBtn} disabled={change.isPending || mismatch}>{change.isPending ? 'Saving…' : 'Change password'}</button>
    </form>
  );
}
