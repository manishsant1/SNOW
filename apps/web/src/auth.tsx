import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, refreshSession, setToken, User } from './api';

/** What the first sign-in step produced. */
export type LoginOutcome =
  | { status: 'signed-in'; user: User }
  | { status: 'mfa'; mfaToken: string } // password accepted: ask for the authenticator code
  | { status: 'mfa-setup'; mfaToken: string }; // this role must enrol in MFA before it can sign in

interface AuthCtx {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<LoginOutcome>;
  completeMfa: (mfaToken: string, proof: { code?: string; recoveryCode?: string }) => Promise<User>;
  /** Adopt a session that the server created for us (e.g. when forced MFA enrolment finishes). */
  adoptSession: (accessToken: string) => Promise<User>;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}
const Ctx = createContext<AuthCtx>(null!);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      if (await refreshSession()) {
        try {
          setUser(await api<User>('/auth/me'));
        } catch {
          /* not signed in */
        }
      }
      setLoading(false);
    })();
  }, []);

  const adoptSession = useCallback(async (accessToken: string) => {
    setToken(accessToken);
    const me = await api<User>('/auth/me');
    setUser(me);
    return me;
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<LoginOutcome> => {
    const r = await api<{ accessToken?: string; mfaRequired?: boolean; mfaSetupRequired?: boolean; mfaToken?: string }>('/auth/login', { method: 'POST', json: { email, password } });
    if (r.mfaRequired) return { status: 'mfa', mfaToken: r.mfaToken! };
    if (r.mfaSetupRequired) return { status: 'mfa-setup', mfaToken: r.mfaToken! };
    return { status: 'signed-in', user: await adoptSession(r.accessToken!) };
  }, [adoptSession]);

  const completeMfa = useCallback(async (mfaToken: string, proof: { code?: string; recoveryCode?: string }) => {
    const r = await api<{ accessToken: string }>('/auth/mfa/verify', { method: 'POST', json: { mfaToken, ...proof } });
    return adoptSession(r.accessToken);
  }, [adoptSession]);

  const refreshUser = useCallback(async () => setUser(await api<User>('/auth/me')), []);

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    setToken(null);
    setUser(null);
  }, []);

  return <Ctx.Provider value={{ user, loading, login, completeMfa, adoptSession, refreshUser, logout }}>{children}</Ctx.Provider>;
}
