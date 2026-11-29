// Shared helpers for the k6 scripts.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE = (__ENV.BASE_URL || 'http://localhost:3300').replace(/\/+$/, '');
export const API = `${BASE}/api/v1`;
export const PASSWORD = __ENV.PERF_PASSWORD || 'Passw0rd!';
// Writes create tickets and requests. Only allow them against throwaway databases.
export const WRITES = __ENV.ALLOW_WRITES === '1';

// Against a real (non-demo) site, one dedicated account does everything: PERF_EMAIL / PERF_PASSWORD.
const single = __ENV.PERF_EMAIL;
export const USERS = single
  ? { agent: single, net: single, manager: single, users: [single] }
  : {
      agent: 'agent.desk@example.test',
      net: 'agent.net@example.test',
      manager: 'manager@example.test',
      users: ['user1@example.test', 'user2@example.test', 'user3@example.test'],
    };

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const tokens = {}; // per VU: email -> { token, at }

/** Log in (once per VU, refreshed before the 15 minute access-token expiry). */
export function tokenFor(email) {
  const hit = tokens[email];
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.token;
  const res = http.post(`${API}/auth/login`, JSON.stringify({ email, password: PASSWORD }), { headers: JSON_HEADERS, tags: { name: 'POST /auth/login' } });
  if (!check(res, { 'login ok': (r) => r.status === 200 })) fail(`login failed for ${email}: ${res.status}`);
  tokens[email] = { token: res.json('accessToken'), at: Date.now() };
  return tokens[email].token;
}

const auth = (email) => ({ headers: { ...JSON_HEADERS, Authorization: `Bearer ${tokenFor(email)}` } });

/** Authenticated request. `name` groups URLs with ids under one metric label. */
export function call(email, method, path, name, body) {
  const params = { ...auth(email), tags: { name: `${method} ${name}` } };
  return http.request(method, `${API}${path}`, body === undefined ? null : JSON.stringify(body), params);
}

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const tag = () => `k6 ${__VU}-${__ITER}-${Date.now().toString(36)}`;

/** Thresholds, loosened or tightened from the environment. */
export const thresholds = (extra = {}) => ({
  http_req_failed: [`rate<${__ENV.MAX_ERROR_RATE || 0.01}`],
  http_req_duration: [`p(95)<${__ENV.P95_MS || 1500}`, `p(99)<${__ENV.P99_MS || 4000}`],
  checks: ['rate>0.99'],
  ...extra,
});
