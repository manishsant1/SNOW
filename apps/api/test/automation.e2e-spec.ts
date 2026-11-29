import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { EventBus } from '../src/events/event-bus';
import { configure } from '../src/main';
import { SlaService } from '../src/sla/sla.service';

const TITLE = 'E2E automation: Network drop';

describe('SLA, rules and notifications (e2e)', () => {
  let app: INestApplication;
  let bus: EventBus;
  let sla: SlaService;
  const prisma = new PrismaClient();
  const tokens: Record<string, string> = {};
  const as = (w: string) => ({ Authorization: `Bearer ${tokens[w]}` });
  const http = () => request(app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;
  const settle = () => bus.flush();

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
    bus = app.get(EventBus);
    sla = app.get(SlaService);
    for (const [k, email] of Object.entries({
      user: 'user3@example.test', desk: 'agent.desk@example.test', net: 'agent.net@example.test',
      mgr: 'manager@example.test', admin: 'admin@example.test',
    })) {
      tokens[k] = (await http().post(api('/auth/login')).send({ email, password: 'Passw0rd!' })).body.accessToken;
    }
  });

  afterAll(async () => {
    await settle().catch(() => undefined);
    const tasks = await prisma.task.findMany({ where: { shortDescription: { startsWith: TITLE } }, select: { id: true } });
    const ids = tasks.map((t) => t.id);
    await prisma.notification.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.ruleExecution.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { entity: 'Task', entityId: { in: ids } } });
    await prisma.task.deleteMany({ where: { id: { in: ids } } }); // cascades comments + SLA timers
    await prisma.$disconnect();
    await app.close();
  });

  let inc: any;
  const view = async (who = 'net') => (await http().get(api(`/incidents/${inc.id}`)).set(as(who)).expect(200)).body;
  const slaOf = (i: any, name: string) => i.slas.find((s: any) => s.name.startsWith(name));

  it('routes a Network incident to Network Operations and attaches SLA timers', async () => {
    inc = (await http().post(api('/incidents')).set(as('user')).send({ shortDescription: TITLE, category: 'Network', impact: 2, urgency: 1 }).expect(201)).body;
    expect(inc.assignmentGroup.name).toBe('Service Desk'); // before automation runs
    await settle();
    const after = await view();
    expect(after.assignmentGroup.name).toBe('Network Operations');
    expect(after.priority).toBe(2);
    expect(after.slas.map((s: any) => s.name).sort()).toEqual(['P2 Resolution (8h)', 'P2 Response (1h)']);
    expect(after.slas.every((s: any) => s.state === 'RUNNING' && s.health === 'on_track')).toBe(true);
    // automation shows in the audit trail
    const act = (await http().get(api(`/incidents/${inc.id}/activity`)).set(as('net'))).body;
    expect(act.some((a: any) => a.actor?.name === 'Automation: Route Network incidents')).toBe(true);
  });

  it('end users never see SLA timers', async () => {
    const asUser = (await http().get(api(`/incidents/${inc.id}`)).set(as('user')).expect(200)).body;
    expect(asUser.slas).toBeUndefined();
  });

  it('confirms receipt to the caller in-app and by (stub) email', async () => {
    const bell = (await http().get(api('/notifications')).set(as('user')).expect(200)).body;
    const n = bell.items.find((x: any) => x.taskNumber === inc.number && x.templateKey === 'incident.created');
    expect(n.subject).toContain(inc.number);
    expect(n.readAt).toBeNull();
    expect(bell.unreadCount).toBeGreaterThanOrEqual(1);
    const mail = (await http().get(api('/notifications/email-outbox')).set(as('admin')).expect(200)).body;
    expect(mail.items.some((m: any) => m.taskNumber === inc.number && m.user.email === 'user3@example.test' && m.status === 'sent')).toBe(true);
    await http().get(api('/notifications/email-outbox')).set(as('desk')).expect(403);
    await http().post(api(`/notifications/${n.id}/read`)).set(as('user')).expect(201);
    const again = (await http().get(api('/notifications?unread=true')).set(as('user'))).body;
    expect(again.items.find((x: any) => x.id === n.id)).toBeUndefined();
  });

  it('response SLA is met when work starts', async () => {
    await http().patch(api(`/incidents/${inc.id}`)).set(as('net')).send({ state: 'In Progress' }).expect(200);
    await settle();
    const i = await view();
    expect(slaOf(i, 'P2 Response').state).toBe('MET');
    expect(slaOf(i, 'P2 Resolution').state).toBe('RUNNING');
  });

  it('pauses the resolution timer on hold and resumes it', async () => {
    await http().patch(api(`/incidents/${inc.id}`)).set(as('net')).send({ state: 'On Hold', onHoldReason: 'Waiting for ISP' }).expect(200);
    await settle();
    const held = await view();
    expect(slaOf(held, 'P2 Resolution')).toMatchObject({ state: 'PAUSED', health: 'paused', breachAt: null });
    const caller = (await http().get(api('/notifications')).set(as('user'))).body.items;
    expect(caller.some((x: any) => x.taskNumber === inc.number && x.templateKey === 'incident.on_hold')).toBe(true);

    await http().patch(api(`/incidents/${inc.id}`)).set(as('net')).send({ state: 'In Progress' }).expect(200);
    await settle();
    const back = await view();
    expect(slaOf(back, 'P2 Resolution').state).toBe('RUNNING');
    expect(slaOf(back, 'P2 Resolution').breachAt).toBeTruthy();
  });

  it('comments notify the other side only', async () => {
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('net')).send({ kind: 'COMMENT', body: 'Checking the circuit' }).expect(201);
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('net')).send({ kind: 'WORK_NOTE', body: 'internal only' }).expect(201);
    await http().post(api(`/incidents/${inc.id}/comments`)).set(as('user')).send({ kind: 'COMMENT', body: 'Thanks!' }).expect(201);
    await settle();
    const userBell = (await http().get(api('/notifications?pageSize=100')).set(as('user'))).body.items.filter((x: any) => x.taskNumber === inc.number);
    expect(userBell.filter((x: any) => x.templateKey === 'incident.agent_replied')).toHaveLength(1); // comment only, not the work note
    expect(userBell.some((x: any) => x.body.includes('internal only'))).toBe(false);
    const netBell = (await http().get(api('/notifications?pageSize=100')).set(as('net'))).body.items;
    expect(netBell.some((x: any) => x.taskNumber === inc.number && x.templateKey === 'incident.customer_replied')).toBe(true);
  });

  it('flags a breach once, notifies, and escalates a P2 to P1 (without looping)', async () => {
    await prisma.taskSla.updateMany({ where: { taskId: inc.id, slaDef: { name: { startsWith: 'P2 Resolution' } } }, data: { breachAt: new Date(Date.now() - 1000), warnAt: null } });
    expect(await sla.tick()).toBeGreaterThanOrEqual(1); // other seeded timers may also be due on a fresh database
    expect(await sla.tick()).toBe(0); // idempotent
    await settle();

    const i = await view();
    expect(slaOf(i, 'P2 Resolution')).toMatchObject({ state: 'BREACHED', health: 'breached' });
    expect(i.priority).toBe(1); // escalated
    const act = (await http().get(api(`/incidents/${inc.id}/activity`)).set(as('net'))).body;
    expect(act.some((a: any) => a.type === 'work_note' && a.actor.name === 'System' && a.body.includes('breached'))).toBe(true);
    expect(act.some((a: any) => a.actor?.name === 'Automation: Escalate breached P1/P2 resolution')).toBe(true);

    const mgr = (await http().get(api('/notifications?pageSize=100')).set(as('mgr'))).body.items;
    expect(mgr.some((x: any) => x.taskNumber === inc.number && x.templateKey === 'incident.escalated')).toBe(true);
    const net = (await http().get(api('/notifications?pageSize=100')).set(as('net'))).body.items;
    expect(net.some((x: any) => x.taskNumber === inc.number && x.templateKey === 'sla.breached')).toBe(true);

    // P2 -> P1 swapped the timers (the re-prioritised ticket now follows the P1 SLAs); no runaway automation
    expect(i.slas.some((s: any) => s.name.startsWith('P1 Resolution'))).toBe(true);
    const runs = await prisma.ruleExecution.count({ where: { taskId: inc.id, rule: { name: 'Escalate breached P1/P2 resolution' } } });
    expect(runs).toBe(1);
  });

  it('redelivering an event does not repeat side effects of rules that already ran', async () => {
    const received = () => prisma.notification.count({ where: { taskId: inc.id, templateKey: 'incident.created', channel: 'IN_APP' } });
    const routed = () => prisma.ruleExecution.count({ where: { taskId: inc.id, rule: { name: { in: ['Route Network incidents', 'Confirm receipt to caller'] } } } });
    expect(await received()).toBe(1);
    const [n0, r0] = [await received(), await routed()];

    const ev = await prisma.outboxEvent.findFirst({ where: { type: 'task.created', payload: { path: ['taskId'], equals: inc.id } } });
    await prisma.outboxEvent.update({ where: { id: ev!.id }, data: { processedAt: null, claimedAt: null, attempts: 0 } });
    await settle();

    expect(await received()).toBe(n0);
    expect(await routed()).toBe(r0);
    // and no rule has two executions for the same event
    const dup = await prisma.ruleExecution.groupBy({ by: ['ruleId', 'eventId'], where: { taskId: inc.id }, _count: true, having: { ruleId: { _count: { gt: 1 } } } });
    expect(dup).toHaveLength(0);
  });

  it('resolving stops the timers', async () => {
    await http().patch(api(`/incidents/${inc.id}`)).set(as('net')).send({ state: 'Resolved', resolutionCode: 'Solved Remotely', resolutionNotes: 'ISP fixed the circuit' }).expect(200);
    await settle();
    const i = await view();
    expect(i.slas.filter((s: any) => ['RUNNING', 'PAUSED'].includes(s.state))).toHaveLength(0);
    expect(slaOf(i, 'P1 Resolution').state).toBe('MET');
    const bell = (await http().get(api('/notifications?pageSize=100')).set(as('user'))).body.items;
    expect(bell.some((x: any) => x.taskNumber === inc.number && x.templateKey === 'incident.resolved')).toBe(true);
  });

  describe('rules API', () => {
    const good = { name: 'E2E temp rule', triggerEvent: 'task.created', conditions: { field: 'category', op: 'eq', value: 'Email' }, actions: [{ type: 'set_field', field: 'urgency', value: 2 }] };
    let id: string;

    it('is restricted by role', async () => {
      await http().get(api('/rules')).set(as('desk')).expect(403);
      await http().get(api('/rules')).set(as('mgr')).expect(200);
      await http().post(api('/rules')).set(as('mgr')).send(good).expect(403);
    });

    it('validates definitions', async () => {
      await http().post(api('/rules')).set(as('admin')).send({ ...good, actions: [{ type: 'explode' }] }).expect(400);
      await http().post(api('/rules')).set(as('admin')).send({ ...good, actions: [{ type: 'notify', template: 'x' }] }).expect(400);
      await http().post(api('/rules')).set(as('admin')).send({ ...good, conditions: { field: 'a', op: 'bogus' } }).expect(400);
      await http().post(api('/rules')).set(as('admin')).send({ ...good, triggerEvent: 'task.exploded' }).expect(400);
    });

    it('creates, tests, toggles and deletes a rule', async () => {
      const r = (await http().post(api('/rules')).set(as('admin')).send(good).expect(201)).body;
      id = r.id;
      const hit = (await http().post(api(`/rules/${id}/test`)).set(as('mgr')).send({ taskId: inc.id }).expect(201)).body;
      expect(hit.matched).toBe(false); // category is Network
      await http().patch(api(`/rules/${id}`)).set(as('admin')).send({ active: false }).expect(200);
      const audit = (await http().get(api(`/audit/Rule/${id}`)).set(as('desk')).expect(200)).body;
      expect(audit.map((a: any) => a.action).sort()).toEqual(['create', 'update']);
      await http().delete(api(`/rules/${id}`)).set(as('admin')).expect(200);
    });
  });

  it('SLA definitions are admin-editable', async () => {
    const defs = (await http().get(api('/sla/definitions')).set(as('desk')).expect(200)).body;
    const p4 = defs.find((d: any) => d.name.startsWith('P4'));
    expect(p4.schedule.name).toBe('Business hours');
    await http().patch(api(`/sla/definitions/${p4.id}`)).set(as('desk')).send({ warnPct: 50 }).expect(403);
    await http().patch(api(`/sla/definitions/${p4.id}`)).set(as('admin')).send({ warnPct: 80 }).expect(200);
    await http().patch(api(`/sla/definitions/${p4.id}`)).set(as('admin')).send({ warnPct: 75 }).expect(200);
  });
});
