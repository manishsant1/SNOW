import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { EventBus } from '../src/events/event-bus';
import { configure } from '../src/main';

describe('Incident lifecycle (e2e)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const http = () => request(app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
    for (const [k, email] of Object.entries({
      user: 'user1@example.test', user2: 'user2@example.test', desk: 'agent.desk@example.test',
      net: 'agent.net@example.test', mgr: 'manager@example.test',
    })) {
      tokens[k] = (await http().post(api('/auth/login')).send({ email, password: 'Passw0rd!' })).body.accessToken;
    }
  });
  afterAll(async () => {
    // let background automation finish, then remove what this suite created so the shared dev DB stays clean
    await app.get(EventBus).flush().catch(() => undefined);
    const p = new PrismaClient();
    const tasks = await p.task.findMany({
      where: { OR: ['VPN drops every hour', 'Disk full on db01', 'Bulk test', 'Version check'].map((t) => ({ shortDescription: { startsWith: t } })) },
      select: { id: true },
    });
    const ids = tasks.map((t) => t.id);
    await p.notification.deleteMany({ where: { taskId: { in: ids } } });
    await p.ruleExecution.deleteMany({ where: { taskId: { in: ids } } });
    await p.auditLog.deleteMany({ where: { entity: 'Task', entityId: { in: ids } } });
    await p.task.deleteMany({ where: { id: { in: ids } } });
    await p.$disconnect();
    await app.close();
  });

  let inc: any;

  it('end user submits an incident; priority comes from impact x urgency', async () => {
    const r = await http().post(api('/incidents')).set(as('user'))
      .send({ shortDescription: 'VPN drops every hour', description: 'Since Monday', category: 'Access & Accounts', impact: 2, urgency: 1 })
      .expect(201);
    inc = r.body;
    expect(inc.number).toMatch(/^INC\d{7}$/);
    expect(inc.state).toBe('New');
    expect(inc.priority).toBe(2);
    expect(inc.assignmentGroup.name).toBe('Service Desk'); // default routing
    expect(inc.contactType).toBe('self-service');
  });

  it('end users cannot assign or edit', async () => {
    await http().post(api('/incidents')).set(as('user')).send({ shortDescription: 'x y z', assignedToId: inc.caller.id }).expect(403);
    await http().patch(api(`/incidents/${inc.id}`)).set(as('user')).send({ shortDescription: 'hacked' }).expect(403);
  });

  it('visibility: owner and desk see it; another end user and other-group agent do not', async () => {
    await http().get(api(`/incidents/${inc.number}`)).set(as('user')).expect(200);
    await http().get(api(`/incidents/${inc.id}`)).set(as('desk')).expect(200);
    await http().get(api(`/incidents/${inc.id}`)).set(as('user2')).expect(404);
    await http().get(api(`/incidents/${inc.id}`)).set(as('net')).expect(404);
    const list = await http().get(api('/incidents?pageSize=200')).set(as('net')).expect(200);
    expect(list.body.items.find((i: any) => i.id === inc.id)).toBeUndefined();
  });

  it('work notes are hidden from end users, comments are shared', async () => {
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('user')).send({ kind: 'WORK_NOTE', body: 'sneaky' }).expect(403);
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('user')).send({ kind: 'COMMENT', body: 'Still happening' }).expect(201);
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('desk')).send({ kind: 'WORK_NOTE', body: 'Checking VPN gateway logs' }).expect(201);
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('desk')).send({ kind: 'COMMENT', body: 'We are looking into it' }).expect(201);

    const agentView = (await http().get(api(`/incidents/${inc.id}/activity`)).set(as('desk')).expect(200)).body;
    expect(agentView.map((a: any) => a.type)).toEqual(expect.arrayContaining(['work_note', 'comment', 'change']));
    const userView = (await http().get(api(`/incidents/${inc.id}/activity`)).set(as('user')).expect(200)).body;
    expect(userView.every((a: any) => a.type === 'comment')).toBe(true);
    expect(userView).toHaveLength(2);
  });

  it('enforces the workflow and its required fields', async () => {
    const patch = (body: object, who = 'desk') => http().patch(api(`/incidents/${inc.id}`)).set(as(who)).send(body);
    await patch({ state: 'Closed' }).expect(400); // New -> Closed not allowed
    await patch({ state: 'On Hold' }).expect(400); // needs reason
    await patch({ state: 'Resolved' }).expect(400); // needs code + notes

    // pick up: In Progress auto-assigns the acting agent
    const ip = (await patch({ state: 'In Progress' }).expect(200)).body;
    expect(ip.state).toBe('In Progress');
    expect(ip.assignedTo.email).toBe('agent.desk@example.test');

    const hold = (await patch({ state: 'On Hold', onHoldReason: 'Waiting for user' }).expect(200)).body;
    expect(hold.onHoldReason).toBe('Waiting for user');
    const back = (await patch({ state: 'In Progress' }).expect(200)).body;
    expect(back.onHoldReason).toBeNull();

    // priority recalculation
    expect((await patch({ impact: 3, urgency: 3 }).expect(200)).body.priority).toBe(4);

    const res = (await patch({ state: 'Resolved', resolutionCode: 'Solved (Permanently)', resolutionNotes: 'Replaced gateway cert' }).expect(200)).body;
    expect(res.state).toBe('Resolved');
    expect(res.resolvedAt).toBeTruthy();
    expect(res.resolutionCode).toBe('Solved (Permanently)');
  });

  it('caller can reopen, then close their own resolved ticket; others cannot', async () => {
    await http().patch(api(`/incidents/${inc.id}`)).set(as('user2')).send({ state: 'Closed' }).expect(404);
    const reopened = (await http().patch(api(`/incidents/${inc.id}`)).set(as('user')).send({ state: 'In Progress' }).expect(200)).body;
    expect(reopened.resolvedAt).toBeNull();
    await http().patch(api(`/incidents/${inc.id}`)).set(as('desk'))
      .send({ state: 'Resolved', resolutionCode: 'Solved Remotely', resolutionNotes: 'Fixed again' }).expect(200);
    const closed = (await http().patch(api(`/incidents/${inc.id}`)).set(as('user')).send({ state: 'Closed' }).expect(200)).body;
    expect(closed.state).toBe('Closed');
    expect(closed.closedAt).toBeTruthy();
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('user')).send({ kind: 'COMMENT', body: 'late' }).expect(400);
  });

  it('records a full audit trail with who/what/when', async () => {
    const audit = (await http().get(api(`/audit/Task/${inc.id}`)).set(as('desk')).expect(200)).body;
    expect(audit.length).toBeGreaterThanOrEqual(7);
    const stateChanges = audit.filter((a: any) => a.diff?.state).map((a: any) => `${a.diff.state.from}>${a.diff.state.to}`);
    expect(stateChanges).toEqual(expect.arrayContaining(['New>In Progress', 'In Progress>On Hold', 'On Hold>In Progress', 'In Progress>Resolved', 'Resolved>Closed']));
    expect(audit.every((a: any) => a.actorId && a.at)).toBe(true);
  });

  it('assignment must respect group membership; group change clears a foreign assignee', async () => {
    const mk = (await http().post(api('/incidents')).set(as('desk')).send({ shortDescription: 'Disk full on db01', category: 'Hardware', callerId: inc.caller.id })).body;
    const groups = (await http().get(api('/groups')).set(as('mgr'))).body.items;
    const net = groups.find((g: any) => g.name === 'Network Operations');
    const desk = (await http().get(api('/auth/me')).set(as('desk'))).body;
    await http().patch(api(`/incidents/${mk.id}`)).set(as('desk')).send({ assignedToId: (await http().get(api('/auth/me')).set(as('net'))).body.id }).expect(400);
    await http().patch(api(`/incidents/${mk.id}`)).set(as('desk')).send({ assignedToId: desk.id }).expect(200);
    const moved = (await http().patch(api(`/incidents/${mk.id}`)).set(as('mgr')).send({ assignmentGroupId: net.id }).expect(200)).body;
    expect(moved.assignedToId).toBeNull();
    await http().get(api(`/incidents/${mk.id}`)).set(as('net')).expect(200); // now in Network's queue
    await http().get(api(`/incidents/${mk.id}`)).set(as('desk')).expect(404); // and out of Desk's
  });

  it('filters, sorts, paginates and bulk-updates', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push((await http().post(api('/incidents')).set(as('desk')).send({ shortDescription: `Bulk test ${i}`, category: 'Other', impact: 2, urgency: 2 })).body.id);
    }
    const page = (await http().get(api('/incidents?q=Bulk test&pageSize=2&sort=-number')).set(as('desk')).expect(200)).body;
    expect(page.items.length).toBe(2);
    expect(page.total).toBeGreaterThanOrEqual(3);
    await http().get(api('/incidents?sort=password')).set(as('desk')).expect(400);

    const me = (await http().get(api('/auth/me')).set(as('desk'))).body;
    const bulk = (await http().post(api('/incidents/bulk')).set(as('desk')).send({ ids: [...ids, '00000000-0000-0000-0000-000000000000'], patch: { assignedToId: me.id } }).expect(201)).body;
    expect(bulk.succeeded).toBe(3);
    expect(bulk.failed).toBe(1);
    const mine = (await http().get(api('/incidents?assignedToId=me&q=Bulk test')).set(as('desk'))).body;
    expect(mine.total).toBeGreaterThanOrEqual(3);
    await http().post(api('/incidents/bulk')).set(as('user')).send({ ids, patch: {} }).expect(403);
  });

  it('rejects stale writes (optimistic concurrency)', async () => {
    const mk = (await http().post(api('/incidents')).set(as('desk')).send({ shortDescription: 'Version check' })).body;
    await http().patch(api(`/incidents/${mk.id}`)).set(as('desk')).send({ category: 'Email', version: mk.version }).expect(200);
    await http().patch(api(`/incidents/${mk.id}`)).set(as('desk')).send({ category: 'Network', version: mk.version }).expect(409);
  });
});
