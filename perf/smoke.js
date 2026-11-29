// Read-only smoke: safe against ANY environment, including production. One virtual user, a few requests.
//   k6 run perf/smoke.js                      (local, :3300)
//   BASE_URL=https://snow-itsm.azurewebsites.net k6 run perf/smoke.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { API, BASE, USERS, call, thresholds } from './lib.js';

export const options = { vus: 1, iterations: 3, thresholds: thresholds() };

export default function () {
  check(http.get(`${API}/health`), { 'health 200': (r) => r.status === 200 });
  check(http.get(`${BASE}/`), { 'web app 200': (r) => r.status === 200 });

  const list = call(USERS.agent, 'GET', '/incidents?open=true&pageSize=25&sort=-priority', '/incidents');
  check(list, { 'incident list 200': (r) => r.status === 200, 'has items': (r) => r.json('items').length > 0 });
  const first = list.json('items.0');
  check(call(USERS.agent, 'GET', `/incidents/${first.id}`, '/incidents/:id'), { 'incident detail 200': (r) => r.status === 200 });
  check(call(USERS.agent, 'GET', `/incidents/${first.id}/activity`, '/incidents/:id/activity'), { 'activity 200': (r) => r.status === 200 });
  check(call(USERS.users[0], 'GET', '/catalog', '/catalog'), { 'catalog 200': (r) => r.status === 200 });
  check(call(USERS.agent, 'GET', '/requests?open=true&pageSize=25', '/requests'), { 'requests 200': (r) => r.status === 200 });
  check(call(USERS.manager, 'GET', '/approvals', '/approvals'), { 'approvals 200': (r) => r.status === 200 });
  sleep(0.5);
}
