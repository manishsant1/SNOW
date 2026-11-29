import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { EventBus } from '../src/events/event-bus';
import { configure } from '../src/main';

describe('Service catalog, approvals and fulfillment (e2e)', () => {
  let app: INestApplication;
  let bus: EventBus;
  const prisma = new PrismaClient();
  const tokens: Record<string, string> = {};
  const items: Record<string, any> = {};
  const created: string[] = []; // request ids this suite made
  const as = (w: string) => ({ Authorization: `Bearer ${tokens[w]}` });
  const http = () => request(app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;
  const settle = () => bus.flush();

  const submit = async (who: string, item: string, variables: object, status = 201) => {
    const r = await http().post(api('/requests')).set(as(who)).send({ itemId: items[item].id, variables }).expect(status);
    if (status === 201) created.push(r.body.id);
    return r.body;
  };
  const get = async (who: string, id: string) => (await http().get(api(`/requests/${id}`)).set(as(who)).expect(200)).body;
  const pending = async (who: string) => (await http().get(api('/approvals')).set(as(who)).expect(200)).body;
  const notifs = async (who: string) => (await http().get(api('/notifications?pageSize=100')).set(as(who)).expect(200)).body.items;
  /** Delivery is asynchronous (any API instance may process the event), so poll instead of asserting once. */
  const gotNotif = async (who: string, key: string, number: string | RegExp) => {
    const match = (n: any) => n.templateKey === key && (typeof number === 'string' ? n.taskNumber === number : number.test(n.taskNumber ?? ''));
    for (let i = 0; i < 20; i++) {
      await settle().catch(() => undefined);
      if ((await notifs(who)).some(match)) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    const ev = await prisma.outboxEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 8, select: { type: true, attempts: true, processedAt: true, claimedAt: true, lastError: true } });
    throw new Error('Notification ' + key + ' for ' + who + ' never arrived. Recent outbox: ' + JSON.stringify(ev));
  };
  const taskByStage = (r: any, stage: number) => r.tasks.filter((t: any) => t.stage === stage);
  const work = async (who: string, taskId: string, state = 'Closed Complete', extra: object = {}) =>
    http().patch(api(`/catalog-tasks/${taskId}`)).set(as(who)).send({ state, ...extra });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
    bus = app.get(EventBus);
    for (const [k, email] of Object.entries({
      user: 'user1@example.test', user2: 'user2@example.test', mgr: 'manager@example.test', admin: 'admin@example.test',
      desk: 'agent.desk@example.test', net: 'agent.net@example.test', app: 'agent.app@example.test', db: 'agent.db@example.test',
    })) {
      tokens[k] = (await http().post(api('/auth/login')).send({ email, password: 'Passw0rd!' })).body.accessToken;
    }
    const cats = (await http().get(api('/catalog')).set(as('user')).expect(200)).body;
    for (const i of cats.flatMap((c: any) => c.items)) items[i.name] = i;
  });

  afterAll(async () => {
    await settle().catch(() => undefined);
    const ritms = await prisma.task.findMany({ where: { parentId: { in: created } }, select: { id: true } });
    const ctasks = await prisma.task.findMany({ where: { parentId: { in: ritms.map((r) => r.id) } }, select: { id: true } });
    const ids = [...created, ...ritms.map((r) => r.id), ...ctasks.map((c) => c.id)];
    await prisma.notification.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.ruleExecution.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { entity: 'Task', entityId: { in: ids } } });
    await prisma.task.deleteMany({ where: { id: { in: ids } } });
    await prisma.catalogItem.deleteMany({ where: { name: { startsWith: 'E2E ' } } });
    await prisma.$disconnect();
    await app.close();
  });

  // ───────── browsing ─────────
  it('lists the catalog and hides routing internals from requesters', async () => {
    expect(Object.keys(items)).toEqual(expect.arrayContaining(['New laptop', 'VPN access', 'New starter onboarding']));
    const laptop = (await http().get(api(`/catalog/items/${items['New laptop'].id}`)).set(as('user')).expect(200)).body;
    expect(laptop.formSchema.length).toBeGreaterThan(3);
    expect(laptop.approvalSteps.map((s: any) => s.name)).toEqual(['Manager approval', 'Security review']);
    expect(laptop.approvalSteps[1].conditional).toBe(true);
    expect(laptop.approvalPolicy).toBeUndefined();
    expect(laptop.fulfillmentTemplate).toBeUndefined();
  });

  // ───────── dynamic form validation ─────────
  it('validates the dynamic form on the server', async () => {
    const r = await http().post(api('/requests')).set(as('user')).send({ itemId: items['New laptop'].id, variables: { model: 'Standard (14")', dock: true } }).expect(400);
    expect(r.body.errors).toMatchObject({ justification: 'Required', dockType: 'Required' }); // dockType visible because dock=true
    const bad = await http().post(api('/requests')).set(as('user')).send({ itemId: items['New laptop'].id, variables: { model: 'Gaming rig', justification: 'x', bogus: 1 } }).expect(400);
    expect(bad.body.errors).toMatchObject({ model: expect.any(String), bogus: 'Unknown field' });
  });

  // ───────── standard laptop: manager approves, three fulfillment stages ─────────
  let laptop: any;
  it('creates REQ + RITM and routes the approval to the requester\'s manager', async () => {
    laptop = await submit('user', 'New laptop', { model: 'Standard (14")', dock: false, dockType: 'USB-C', justification: 'New joiner' });
    expect(laptop.number).toMatch(/^REQ\d{7}$/);
    expect(laptop.item.number).toMatch(/^RITM\d{7}$/);
    expect(laptop.state).toBe('Pending Approval');
    expect(laptop.approvals).toHaveLength(1);
    expect(laptop.approvals[0]).toMatchObject({ stepName: 'Manager approval', state: 'requested', approver: { name: 'Morgan Manager' } });
    expect(laptop.item.answers.map((a: any) => a.key)).not.toContain('dockType'); // hidden answer dropped
    expect(laptop.tasks).toHaveLength(0); // nothing to fulfil until approved

    const list = await pending('mgr');
    const a = list.find((x: any) => x.request.number === laptop.number);
    expect(a.request.requester.name).toBe('Uma User');
    expect(a.request.details.find((d: any) => d.key === 'justification').value).toBe('New joiner');
    expect((await pending('user')).find((x: any) => x.request.number === laptop.number)).toBeUndefined();
    await settle();
    expect(await gotNotif('mgr', 'approval.requested', laptop.number)).toBe(true);
  });

  it('only the approver can decide, and not on their own request', async () => {
    const a = (await pending('mgr')).find((x: any) => x.request.number === laptop.number);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('user')).send({ decision: 'approved' }).expect(404);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('desk')).send({ decision: 'approved' }).expect(404);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('mgr')).send({ decision: 'rejected' }).expect(400); // reason required
  });

  it('approval opens only the first fulfillment stage', async () => {
    const a = (await pending('mgr')).find((x: any) => x.request.number === laptop.number);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('mgr')).send({ decision: 'approved', comments: 'Fine' }).expect(201);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('mgr')).send({ decision: 'approved' }).expect(409); // already decided
    laptop = await get('user', laptop.id);
    expect(laptop.state).toBe('In Progress');
    expect(laptop.item.approvalState).toBe('approved');
    expect(laptop.tasks.map((t: any) => [t.stage, t.state])).toEqual([[1, 'Open'], [2, 'Pending'], [3, 'Pending']]);
    expect(laptop.tasks[0].shortDescription).toContain('Standard (14")'); // variables rendered into the task
    expect(laptop.tasks[0].shortDescription).toContain('Uma User');
    await settle();
    expect(await gotNotif('user', 'request.approved', laptop.number)).toBe(true);
    expect(await gotNotif('desk', 'catalog_task.assigned', /^SCTASK/)).toBe(true);
  });

  it('requesters never see agent-only fulfillment detail', async () => {
    const u = await get('user', laptop.id);
    expect(u.tasks[0].assignedTo).toBeUndefined();
    expect(u.tasks[0].group).toBeUndefined();
    const ag = await get('desk', laptop.id);
    expect(ag.tasks[0].group).toBe('Service Desk');
    await http().get(api(`/requests/${laptop.id}`)).set(as('user2')).expect(404);
    await http().get(api(`/requests/${laptop.item.number}`)).set(as('user')).expect(200); // RITM number resolves to the request
  });

  it('runs fulfillment stage by stage', async () => {
    const t1 = laptop.tasks[0];
    await http().get(api(`/catalog-tasks/${t1.id}`)).set(as('net')).expect(404); // other group's agent
    await http().get(api('/catalog-tasks')).set(as('user')).expect(403);
    await work('desk', laptop.tasks[1].id).then((r) => expect(r.status).toBe(400)); // Pending: not startable yet

    await work('desk', t1.id, 'In Progress').then((r) => { expect(r.status).toBe(200); expect(r.body.assignedTo.name).toBe('Dana Desk'); });
    await work('desk', t1.id, 'Closed Complete', { notes: 'PO raised' }).then((r) => expect(r.status).toBe(200));
    let r = await get('desk', laptop.id);
    expect(r.tasks.map((t: any) => t.state)).toEqual(['Closed Complete', 'Open', 'Pending']);
    expect(r.state).toBe('In Progress');

    await work('desk', r.tasks[1].id).then((x) => expect(x.status).toBe(200));
    r = await get('desk', laptop.id);
    expect(r.tasks[2].state).toBe('Open');
    await work('desk', r.tasks[2].id).then((x) => expect(x.status).toBe(200));

    r = await get('user', laptop.id);
    expect(r.state).toBe('Fulfilled');
    expect(r.closedAt).toBeTruthy();
    await settle();
    expect(await gotNotif('user', 'request.fulfilled', laptop.number)).toBe(true);
    await http().post(api(`/requests/${laptop.id}/cancel`)).set(as('user')).expect(400); // too late
  });

  // ───────── developer laptop: conditional second approval (group) ─────────
  it('adds the security step only for developer workstations, one approver of the group is enough', async () => {
    const r = await submit('user', 'New laptop', { model: 'Developer workstation', justification: 'Builds' });
    const mgrA = (await pending('mgr')).find((x: any) => x.request.number === r.number);
    await http().post(api(`/approvals/${mgrA.id}/decide`)).set(as('mgr')).send({ decision: 'approved' }).expect(201);

    let d = await get('user', r.id);
    expect(d.state).toBe('Pending Approval'); // second step now open
    expect(d.approvals.map((a: any) => [a.stepName, a.state])).toEqual([['Manager approval', 'approved'], ['Security review', 'requested']]);
    expect(d.tasks).toHaveLength(0);

    const secA = (await pending('app')).find((x: any) => x.request.number === r.number);
    expect(secA.viaGroup).toBe('Application Support');
    await http().post(api(`/approvals/${secA.id}/decide`)).set(as('db')).send({ decision: 'approved' }).expect(404); // not in that group
    await http().post(api(`/approvals/${secA.id}/decide`)).set(as('app')).send({ decision: 'approved' }).expect(201);
    d = await get('user', r.id);
    expect(d.state).toBe('In Progress');
    expect(d.tasks.length).toBe(3);
  });

  // ───────── rejection ─────────
  it('rejecting stops the request, creates no tasks and tells the requester why', async () => {
    const r = await submit('user2', 'Software installation', { software: 'Figma', seats: 2, reason: 'Design work' });
    const a = (await pending('mgr')).find((x: any) => x.request.number === r.number);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('mgr')).send({ decision: 'rejected', comments: 'No budget this quarter' }).expect(201);
    const d = await get('user2', r.id);
    expect(d.state).toBe('Rejected');
    expect(d.item.approvalState).toBe('rejected');
    expect(d.tasks).toHaveLength(0);
    expect(d.approvals[0]).toMatchObject({ state: 'rejected', comments: 'No budget this quarter' });
    await settle();
    const n = (await notifs('user2')).find((x: any) => x.templateKey === 'request.rejected' && x.taskNumber === r.number);
    expect(n.body).toContain('No budget this quarter');
    expect((await pending('mgr')).find((x: any) => x.request.number === r.number)).toBeUndefined(); // gone from the queue
  });

  it('licensed software adds a budget approval; free tools do not', async () => {
    const free = await submit('user2', 'Software installation', { software: 'Slack', seats: 1, reason: 'Chat' });
    expect(free.approvals).toHaveLength(1);
    const paid = await submit('user2', 'Software installation', { software: 'Adobe Creative Cloud', seats: 1, reason: 'Design' });
    const a = (await pending('mgr')).find((x: any) => x.request.number === paid.number);
    await http().post(api(`/approvals/${a.id}/decide`)).set(as('mgr')).send({ decision: 'approved' }).expect(201);
    const d = await get('user2', paid.id);
    expect(d.approvals.map((x: any) => x.stepName)).toEqual(['Manager approval', 'Licence budget approval']);
  });

  // ───────── cancel ─────────
  it('a requester can cancel while approval is pending; approvals are withdrawn', async () => {
    const r = await submit('user', 'Database access', { database: 'CRM', level: 'Read only' });
    await http().post(api(`/requests/${r.id}/cancel`)).set(as('user2')).expect(404);
    const c = (await http().post(api(`/requests/${r.id}/cancel`)).set(as('user')).expect(201)).body;
    expect(c.state).toBe('Cancelled');
    expect(c.approvals[0].state).toBe('cancelled');
    expect((await pending('mgr')).find((x: any) => x.request.number === r.number)).toBeUndefined();
  });

  // ───────── no approvals needed, incomplete task ─────────
  it('goes straight to fulfillment when no approval applies, and a failed task closes the request as incomplete', async () => {
    const r = await submit('user', 'VPN access', { device: 'Company laptop' });
    expect(r.state).toBe('In Progress');
    expect(r.approvals).toHaveLength(0);
    expect(r.item.approvalState).toBe('not_required');
    expect(r.tasks.map((t: any) => [t.stage, t.state])).toEqual([[1, 'Open'], [2, 'Pending']]);

    const t1 = (await get('desk', r.id)).tasks[0]; // the request belongs to the service desk queue; the task to Network Operations
    await work('net', t1.id, 'Closed Incomplete').then((x) => expect(x.status).toBe(400)); // needs an explanation
    await work('net', t1.id, 'Closed Incomplete', { notes: 'Licence pool exhausted' }).then((x) => expect(x.status).toBe(200));
    const d = await get('user', r.id);
    expect(d.state).toBe('Closed Incomplete');
    expect(d.tasks.map((t: any) => t.state)).toEqual(['Closed Incomplete', 'Cancelled']);
    await settle();
    expect(await gotNotif('user', 'request.incomplete', r.number)).toBe(true);
  });

  it('shows the requester only their own requests; agents see the service desk queue', async () => {
    const mine = (await http().get(api('/requests?pageSize=100')).set(as('user2')).expect(200)).body;
    expect(mine.items.every((x: any) => x.caller.email === 'user2@example.test')).toBe(true);
    const all = (await http().get(api('/requests?pageSize=100')).set(as('desk')).expect(200)).body;
    expect(all.items.some((x: any) => x.number === laptop.number)).toBe(true);
    const open = (await http().get(api('/requests?pageSize=100&open=true')).set(as('desk')).expect(200)).body;
    expect(open.items.some((x: any) => x.number === laptop.number)).toBe(false); // fulfilled: not open
    expect(open.items.every((x: any) => !['Fulfilled', 'Rejected', 'Cancelled', 'Closed Incomplete'].includes(x.state))).toBe(true);
    await http().get(api('/requests')).set(as('net')).expect(200);
  });

  it('collects customer comments on a request', async () => {
    const r = await submit('user', 'VPN access', { device: 'Mobile' });
    await http().post(api(`/requests/${r.id}/comments`)).set(as('user')).send({ kind: 'COMMENT', body: 'Any update?' }).expect(201);
    await http().post(api(`/requests/${r.id}/comments`)).set(as('desk')).send({ kind: 'WORK_NOTE', body: 'Chasing network team' }).expect(201);
    const asUser = (await http().get(api(`/requests/${r.id}/activity`)).set(as('user')).expect(200)).body;
    expect(asUser.map((a: any) => a.type)).toEqual(['comment']);
    const asAgent = (await http().get(api(`/requests/${r.id}/activity`)).set(as('desk')).expect(200)).body;
    expect(asAgent.map((a: any) => a.type)).toEqual(expect.arrayContaining(['comment', 'work_note', 'change']));
  });

  it('a requester in the approver group cannot approve their own request', async () => {
    // admin has no manager, so the step falls back to the Service Desk group, which admin belongs to
    const r = await submit('admin', 'Software installation', { software: 'Slack', seats: 1, reason: 'Self' });
    expect(r.approvals[0].approver.name).toContain('Service Desk');
    const mine = (await pending('admin')).find((x: any) => x.request.number === r.number);
    if (mine) await http().post(api(`/approvals/${mine.id}/decide`)).set(as('admin')).send({ decision: 'approved' }).expect(403);
    const deskA = (await pending('desk')).find((x: any) => x.request.number === r.number);
    await http().post(api(`/approvals/${deskA.id}/decide`)).set(as('desk')).send({ decision: 'approved' }).expect(201);
    expect((await get('admin', r.id)).state).toBe('In Progress');
  });

  // ───────── admin ─────────
  describe('catalog administration', () => {
    const base = (categoryId: string) => ({
      categoryId, name: 'E2E Test item', shortDescription: 'Temporary', formSchema: [{ key: 'note', label: 'Note', type: 'text' }],
      approvalPolicy: { steps: [{ name: 'Boss', type: 'requester_manager' }] }, fulfillmentTemplate: { tasks: [{ name: 'Do it', group: 'Service Desk', stage: 1 }] },
    });
    let categoryId: string;
    let id: string;

    it('is admin-only', async () => {
      categoryId = items['VPN access'].categoryId;
      await http().post(api('/catalog/items')).set(as('mgr')).send(base(categoryId)).expect(403);
      await http().get(api('/catalog/admin/items')).set(as('desk')).expect(403);
    });

    it('rejects bad definitions with readable reasons', async () => {
      const r = await http().post(api('/catalog/items')).set(as('admin')).send({
        ...base(categoryId),
        formSchema: [{ key: 'Bad Key', label: 'x', type: 'text' }, { key: 'pick', label: 'P', type: 'select', options: [] }],
        approvalPolicy: { steps: [{ name: 'Ghost', type: 'group', group: 'No Such Group' }] },
        fulfillmentTemplate: { tasks: [{ name: 'T', group: 'Nowhere', stage: 0 }] },
      }).expect(400);
      expect(r.body.message).toContain('lowercase');
      expect(r.body.message).toContain('options');
      expect(r.body.message).toContain('unknown group "No Such Group"');
      expect(r.body.message).toContain('stage');
    });

    it('creates an item that immediately works, then retires it once used', async () => {
      id = (await http().post(api('/catalog/items')).set(as('admin')).send(base(categoryId)).expect(201)).body.id;
      const listed = (await http().get(api('/catalog')).set(as('user')).expect(200)).body.flatMap((c: any) => c.items);
      const it = listed.find((x: any) => x.id === id);
      expect(it).toBeTruthy();
      const r = (await http().post(api('/requests')).set(as('user')).send({ itemId: id, variables: { note: 'hi' } }).expect(201)).body;
      created.push(r.id);
      const del = (await http().delete(api(`/catalog/items/${id}`)).set(as('admin')).expect(200)).body;
      expect(del).toEqual({ deleted: false, retired: true });
      const after = (await http().get(api('/catalog')).set(as('user'))).body.flatMap((c: any) => c.items);
      expect(after.find((x: any) => x.id === id)).toBeUndefined(); // no longer orderable
      await http().post(api('/requests')).set(as('user')).send({ itemId: id, variables: {} }).expect(404);
    });
  });
});
