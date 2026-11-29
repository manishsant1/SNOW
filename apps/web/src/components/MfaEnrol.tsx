import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api';
import { btnCls, ErrorMsg, inputCls, primaryBtn } from './ui';

interface Props {
  /** Present when enrolment is forced at sign-in (no session yet). Otherwise the signed-in user's token is used. */
  mfaToken?: string;
  /** Called after the user confirms they saved their recovery codes. `accessToken` is set for forced enrolment. */
  onComplete: (r: { accessToken?: string }) => void | Promise<void>;
  onCancel?: () => void;
}

/** Scan a QR code, prove it works with a code, then save the one-time recovery codes. */
export function MfaEnrol({ mfaToken, onComplete, onCancel }: Props) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [done, setDone] = useState<{ recoveryCodes: string[]; accessToken?: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const start = useMutation({
    mutationFn: () => api<{ secret: string; otpauthUrl: string }>('/auth/mfa/setup', { method: 'POST', json: mfaToken ? { mfaToken } : {} }),
    onSuccess: async (s) => { setSetup(s); setQr(await QRCode.toDataURL(s.otpauthUrl, { margin: 1, width: 192 })); },
  });
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[]; accessToken?: string }>('/auth/mfa/enable', { method: 'POST', json: { code, ...(mfaToken ? { mfaToken } : {}) } }),
    onSuccess: setDone,
  });
  useEffect(() => { start.mutate(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  if (done) {
    const text = done.recoveryCodes.join('\n');
    return (
      <section aria-label="Recovery codes" className="space-y-3">
        <h2 className="text-lg font-semibold">Save your recovery codes</h2>
        <p className="text-sm text-muted">
          If you lose your phone, each of these codes can sign you in <strong>once</strong>. They are shown only now: store them somewhere safe,
          such as a password manager.
        </p>
        <ul className="grid grid-cols-2 gap-1 rounded-md border border-border bg-bg p-3 font-mono text-sm" aria-label="Recovery codes">
          {done.recoveryCodes.map((c) => <li key={c}>{c}</li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls} onClick={async () => { await navigator.clipboard?.writeText(text); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</button>
          <a className={btnCls} download="itsm-recovery-codes.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text + '\n')}`}>Download</a>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved these codes somewhere safe
        </label>
        <button className={primaryBtn} disabled={!saved} onClick={() => onComplete({ accessToken: done.accessToken })}>Continue</button>
      </section>
    );
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }} aria-label="Set up two-step verification">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>Install an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).</li>
        <li>Scan the QR code, or type the setup key into the app.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <ErrorMsg error={start.error} />
      {setup && (
        <div className="flex flex-wrap items-start gap-4">
          {qr && <img src={qr} width={192} height={192} className="rounded-md border border-border bg-white" alt="QR code for your authenticator app. If you cannot scan it, use the setup key next to it." />}
          <div className="min-w-0 text-sm">
            <p className="text-muted">Setup key</p>
            <code className="block break-all rounded bg-bg px-2 py-1 font-mono" aria-label="Setup key">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
          </div>
        </div>
      )}
      <div>
        <label htmlFor="mfa-code" className="mb-1 block text-sm text-muted">6-digit code</label>
        <input id="mfa-code" className={`${inputCls} !w-40 font-mono tracking-widest`} inputMode="numeric" autoComplete="one-time-code" maxLength={8} required
          value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))} />
      </div>
      <ErrorMsg error={enable.error} />
      <div className="flex gap-2">
        <button className={primaryBtn} disabled={!setup || code.replace(/\s/g, '').length !== 6 || enable.isPending}>{enable.isPending ? 'Checking…' : 'Turn on'}</button>
        {onCancel && <button type="button" className={btnCls} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
