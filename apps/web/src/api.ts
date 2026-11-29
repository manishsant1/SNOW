export type Role = 'END_USER' | 'AGENT' | 'MANAGER' | 'ADMIN';
export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  department: string | null;
  mfaEnabled?: boolean;
  mustChangePassword?: boolean;
  mfaRequired?: boolean;
  groups?: { id: string; name: string }[];
}

export const ROLE_RANK: Record<Role, number> = { END_USER: 0, AGENT: 1, MANAGER: 2, ADMIN: 3 };
export const hasRole = (u: { role: Role } | null | undefined, min: Role) => !!u && ROLE_RANK[u.role] >= ROLE_RANK[min];

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
export const setToken = (t: string | null) => (accessToken = t);

export class ApiError extends Error {
  constructor(public status: number, message: string, public errors?: Record<string, string>) {
    super(message);
  }
}

/** Uses the httpOnly refresh cookie to get a new access token. De-duplicated across concurrent callers. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })
    .then(async (r) => {
      if (!r.ok) return false;
      accessToken = (await r.json()).accessToken;
      return true;
    })
    .catch(() => false)
    .finally(() => (refreshing = null));
  return refreshing;
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const doFetch = () =>
    fetch(`/api/v1${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  let res = await doFetch();
  if (res.status === 401 && !path.startsWith('/auth/') && (await refreshSession())) res = await doFetch();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
    throw new ApiError(res.status, msg ?? res.statusText, body.errors && !Array.isArray(body.errors) ? body.errors : undefined);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}
