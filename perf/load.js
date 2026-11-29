// Load profiles. Realistic mixes of agent work, self-service bursts and automation latency.
//
//   PROFILE=ci       ~1 min, small   (runs in every pull request pipeline)
//   PROFILE=nightly  ~6 min, medium
//   PROFILE=soak     long, steady    (DURATION=30m by default; watch memory and event backlog)
//
//   ALLOW_WRITES=1 PROFILE=ci k6 run perf/load.js     <- writes create tickets: throwaway databases only!
//
// Custom metrics:
//   automation_latency_ms     how long until the rules engine has routed a new ticket to its team
//   notification_latency_ms   how long until the caller's "received" notification exists
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { USERS, WRITES, call, pick, tag, thresholds } from './lib.js';

const automationLatency = new Trend('automation_latency_ms', true);
const notificationLatency = new Trend('notification_latency_ms', true);
const ticketsCreated = new Counter('tickets_created');
const requestsCreated = new Counter('requests_created');

const PROFILE = __ENV.PROFILE || 'ci';
const p = {
  ci: { agents: 5, users: 8, probes: 2, hold: '40s', up: '10s', down: '5s' },
  nightly: { agents: 15, users: 30, probes: 3, hold: '4m', up: '1m', down: '30s' },
  soak: { agents: 8, users: 15, probes: 2, hold: __ENV.DURATION || '30m', up: '2m', down: '1m' },
}[PROFILE];
if (!p) throw new Error(`unknown PROFILE ${PROFILE}`);

const ramp = (target, exec) => ({
  executor: 'ramping-vus', exec, startVUs: 0, gracefulRampDown: '15s',
  stages: [{ duration: p.up, target }, { duration: p.hold, target }, { duration: p.down, target: 0 }],
});

export const options = {
  scenarios: {
    agents: ramp(p.agents, 'agent'),
    self_service: ramp(p.users, 'selfService'),
    // Few VUs: each iteration polls for several seconds, so this measures latency, not throughput.
    automation: ramp(p.probes, 'automation'),
  },
  thresholds: thresholds({
    // Rules and notifications are asynchronous: under load they may lag, but not unboundedly.
    automation_latency_ms: [`p(95)<${__ENV.AUTOMATION_P95_MS || 15000}`],
    notification_latency_ms: [`p(95)<${__ENV.NOTIFICATION_P95_MS || 20000}`],
  }),
};

// ── agents: work the queue ───────────────────────────────────────────────
export function agent() {
  const list = call(USERS.agent, 'GET', '/incidents?open=true&pageSize=25&sort=-priority', '/incidents');
  check(list, { 'list 200': (r) => r.status === 200 });
  call(USERS.agent, 'GET', `/incidents?q=${pick(['vpn', 'laptop', 'printer', 'access', 'email'])}&pageSize=10`, '/incidents?q');
  call(USERS.agent, 'GET', '/incidents?assignedToId=unassigned&open=true', '/incidents?unassigned');

  const items = list.status === 200 ? list.json('items') : [];
  if (items.length) {
    const t = pick(items);
    check(call(USERS.agent, 'GET', `/incidents/${t.id}`, '/incidents/:id'), { 'detail 200': (r) => r.status === 200 });
    call(USERS.agent, 'GET', `/incidents/${t.id}/activity`, '/incidents/:id/activity');
  }
  call(USERS.agent, 'GET', '/requests?open=true', '/requests');
  call(USERS.agent, 'GET', '/catalog-tasks?open=true', '/catalog-tasks');
  call(USERS.agent, 'GET', '/notifications?pageSize=15', '/notifications');

  if (WRITES) {
    // A whole ticket lifecycle on the agent's own record (no contention on shared rows).
    const created = call(USERS.agent, 'POST', '/incidents', '/incidents', { shortDescription: tag(), category: 'Other', impact: 3, urgency: 3, callerId: undefined });
    if (check(created, { 'created 201': (r) => r.status === 201 })) {
      ticketsCreated.add(1);
      const id = created.json('id');
      check(call(USERS.agent, 'PATCH', `/incidents/${id}`, '/incidents/:id', { state: 'In Progress' }), { 'start 200': (r) => r.status === 200 });
      check(call(USERS.agent, 'POST', `/incidents/${id}/comments`, '/incidents/:id/comments', { kind: 'WORK_NOTE', body: 'Load test note' }), { 'note 201': (r) => r.status === 201 });
      check(call(USERS.agent, 'PATCH', `/incidents/${id}`, '/incidents/:id', { state: 'Resolved', resolutionCode: 'Solved Remotely', resolutionNotes: 'load test' }), { 'resolve 200': (r) => r.status === 200 });
    }
  }
  sleep(1 + Math.random() * 2);
}

// ── end users: report, browse, request ────────────────────────────────────
export function selfService() {
  const u = pick(USERS.users);
  call(u, 'GET', '/incidents?pageSize=20&sort=-updatedAt', '/incidents (mine)');
  const cat = call(u, 'GET', '/catalog', '/catalog');
  check(cat, { 'catalog 200': (r) => r.status === 200 });
  call(u, 'GET', '/requests?mine=true&pageSize=20', '/requests (mine)');
  call(u, 'GET', '/notifications?pageSize=15', '/notifications');

  if (WRITES) {
    if (Math.random() < 0.6) {
      const r = call(u, 'POST', '/incidents', '/incidents', { shortDescription: tag(), description: 'k6 self-service burst', category: pick(['Network', 'Software', 'Email', 'Other']), impact: pick([2, 3]), urgency: pick([2, 3]) });
      if (check(r, { 'incident 201': (x) => x.status === 201 })) ticketsCreated.add(1);
    } else {
      const items = cat.status === 200 ? cat.json().flatMap((c) => c.items) : [];
      const vpn = items.find((i) => i.name === 'VPN access'); // no approval: goes straight to fulfillment
      if (vpn) {
        const r = call(u, 'POST', '/requests', '/requests', { itemId: vpn.id, variables: { device: pick(['Company laptop', 'Mobile']) } });
        if (check(r, { 'request 201': (x) => x.status === 201 })) requestsCreated.add(1);
      }
    }
  }
  sleep(1 + Math.random() * 3);
}

// ── automation latency: submit a Network ticket, time how long routing + notification take ──
export function automation() {
  if (!WRITES) { sleep(5); return; }
  const u = pick(USERS.users);
  const start = Date.now();
  const r = call(u, 'POST', '/incidents', '/incidents', { shortDescription: tag(), category: 'Network', impact: 3, urgency: 3 });
  if (!check(r, { 'probe 201': (x) => x.status === 201 })) return;
  ticketsCreated.add(1);
  const id = r.json('id');

  let routed = false;
  let notified = false;
  while (Date.now() - start < 40000 && !(routed && notified)) {
    sleep(0.5);
    if (!routed) {
      const d = call(u, 'GET', `/incidents/${id}`, '/incidents/:id (poll)');
      if (d.status === 200 && d.json('assignmentGroup.name') === 'Network Operations') { routed = true; automationLatency.add(Date.now() - start); }
    }
    if (!notified) {
      const n = call(u, 'GET', '/notifications?pageSize=5', '/notifications (poll)');
      if (n.status === 200 && n.json('items').some((x) => x.taskNumber === r.json('number') && x.templateKey === 'incident.created')) { notified = true; notificationLatency.add(Date.now() - start); }
    }
  }
  check(null, { 'ticket routed within 40s': () => routed, 'caller notified within 40s': () => notified });
  sleep(1);
}
