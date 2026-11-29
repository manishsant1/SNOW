import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { checkPassword } from '../src/auth/password';
import { configure } from '../src/main';

const PREFIX = 'usr-e2e-';
const unique = () => `${PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;
const NEW_PW = 'Marmalade-lighthouse-canoe-31';

describe('adding and managing users (e2e)', () => {
  let app: INestApplication;
  let admin: string;
  const prisma = new PrismaClient();
  const http = () => request(app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = (email: string, password: string) => http().post(api('/auth/login')).send({ email, password });
  const asDemo = async (email: string) => (await login(email, 'Passw0rd!')).body.accessToken as string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
    admin = await asDemo('admin@example.test');
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
    await prisma.$disconnect();
    await app.close();
  });

  describe('nobody can register themselves', () => {
    it('refuses anonymous and non-admin attempts to create accounts', async () => {
      const body = { email: unique(), name: 'Intruder', role: 'ADMIN' };
      await http().post(api('/users')).send(body).expect(401);
      for (const who of ['user1@example.test', 'agent.desk@example.test', 'manager@example.test']) {
        await http().post(api('/users')).set(bearer(await asDemo(who))).send(body).expect(403);
        await http().post(api('/users/bulk')).set(bearer(await asDemo(who))).send({ users: [body] }).expect(403);
      }
      expect(await prisma.user.count({ where: { name: 'Intruder' } })).toBe(0);
    });
    it('has no public sign-up route', async () => {
      for (const p of ['/auth/register', '/auth/signup', '/register', '/users/register']) await http().post(api(p)).send({ email: unique(), password: NEW_PW, name: 'x' }).expect((r) => expect([401, 404]).toContain(r.status));
    });
    it('only an admin can change roles or deactivate', async () => {
      const u = await http().post(api('/users')).set(bearer(admin)).send({ email: unique(), name: 'Role Test', role: 'END_USER' }).expect(201);
      const mgr = await asDemo('manager@example.test');
      await http().patch(api(`/users/${u.body.id}`)).set(bearer(mgr)).send({ role: 'ADMIN' }).expect(403);
      await http().put(api(`/users/${u.body.id}/groups`)).set(bearer(mgr)).send({ groupIds: [] }).expect(403);
    });
  });

  describe('adding one person', () => {
    it('generates a strong temporary password, shown once, that must be changed at first sign-in', async () => {
      const email = unique().toUpperCase().replace('@EXAMPLE.TEST', '@example.test'); // case does not matter
      const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name: '  Priya Training  ', role: 'END_USER', department: 'Cohort 7' }).expect(201);
      expect(r.body).toMatchObject({ email: email.toLowerCase(), name: 'Priya Training', role: 'END_USER', department: 'Cohort 7', active: true, mustChangePassword: true, groups: [] });
      const temp = r.body.temporaryPassword as string;
      expect(temp).toHaveLength(20);
      expect(checkPassword(temp)).toEqual([]);
      expect(JSON.stringify(r.body)).not.toMatch(/passwordHash|mfaSecret/);

      const s = await login(email, temp).expect(200);
      expect(s.body.user.mustChangePassword).toBe(true);
      expect((await http().get(api('/incidents')).set(bearer(s.body.accessToken)).expect(403)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      const done = await http().post(api('/auth/password')).set(bearer(s.body.accessToken)).send({ currentPassword: temp, newPassword: NEW_PW }).expect(200);
      await http().get(api('/incidents')).set(bearer(done.body.accessToken)).expect(200);

      // the temporary password is not stored anywhere readable
      const again = await http().get(api(`/users/${r.body.id}`)).set(bearer(admin)).expect(200);
      expect(JSON.stringify(again.body)).not.toContain(temp);
      expect(((await http().get(api(`/audit/User/${r.body.id}`)).set(bearer(admin))).body as any[]).map((a) => a.action)).toContain('create');
    });

    it('lets the admin choose the password instead, if they prefer (still checked by the policy)', async () => {
      await http().post(api('/users')).set(bearer(admin)).send({ email: unique(), name: 'Weak One', role: 'END_USER', password: 'password' }).expect(400);
      const email = unique();
      const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name: 'Chosen Pw', role: 'END_USER', password: NEW_PW }).expect(201);
      expect(r.body.temporaryPassword).toBeUndefined();
      expect(r.body.mustChangePassword).toBe(false);
      await login(email, NEW_PW).expect(200);
    });

    it('rejects duplicates (any capitalisation), bad addresses and reserved addresses with clear messages', async () => {
      const email = unique();
      await http().post(api('/users')).set(bearer(admin)).send({ email, name: 'First', role: 'END_USER' }).expect(201);
      const dup = await http().post(api('/users')).set(bearer(admin)).send({ email: email.toUpperCase(), name: 'Second', role: 'END_USER' }).expect(409);
      expect(dup.body.message).toMatch(/already exists/i);
      await http().post(api('/users')).set(bearer(admin)).send({ email: 'not-an-email', name: 'X', role: 'END_USER' }).expect(400);
      await http().post(api('/users')).set(bearer(admin)).send({ email: 'system@itsm.local', name: 'X', role: 'ADMIN' }).expect(400);
      await http().post(api('/users')).set(bearer(admin)).send({ email: unique(), name: 'X', role: 'SUPERUSER' }).expect(400);
    });

    it('can add another administrator, but only an administrator can', async () => {
      const email = unique();
      const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name: 'Second Admin', role: 'ADMIN' }).expect(201);
      const s = await login(email, r.body.temporaryPassword).expect(200);
      const changed = await http().post(api('/auth/password')).set(bearer(s.body.accessToken)).send({ currentPassword: r.body.temporaryPassword, newPassword: NEW_PW }).expect(200);
      await http().post(api('/users')).set(bearer(changed.body.accessToken)).send({ email: unique(), name: 'Third', role: 'END_USER' }).expect(201); // the new admin can add people
    });
  });

  describe('groups', () => {
    it('puts a new agent in the chosen groups, visible straight away', async () => {
      const groups = (await http().get(api('/groups?pageSize=100')).set(bearer(admin))).body.items;
      const net = groups.find((g: any) => g.name === 'Network Operations');
      const dba = groups.find((g: any) => g.name === 'Database Team');
      const email = unique();
      const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name: 'Group Agent', role: 'AGENT', groupIds: [net.id] }).expect(201);
      expect(r.body.groups.map((g: any) => g.name)).toEqual(['Network Operations']);
      const s = await login(email, r.body.temporaryPassword).expect(200);
      const t = (await http().post(api('/auth/password')).set(bearer(s.body.accessToken)).send({ currentPassword: r.body.temporaryPassword, newPassword: NEW_PW }).expect(200)).body.accessToken;
      expect((await http().get(api('/groups')).set(bearer(t)).expect(200)).body.items.map((g: any) => g.name)).toEqual(['Network Operations']);

      // change the groups: same token, takes effect on the next request
      const upd = await http().put(api(`/users/${r.body.id}/groups`)).set(bearer(admin)).send({ groupIds: [dba.id] }).expect(200);
      expect(upd.body.groups.map((g: any) => g.name)).toEqual(['Database Team']);
      expect((await http().get(api('/groups')).set(bearer(t)).expect(200)).body.items.map((g: any) => g.name)).toEqual(['Database Team']);
      await http().put(api(`/users/${r.body.id}/groups`)).set(bearer(admin)).send({ groupIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400);
      expect(((await http().get(api(`/audit/User/${r.body.id}`)).set(bearer(admin))).body as any[]).map((a) => a.action)).toContain('groups_changed');
    });
    it('lists each person with their groups', async () => {
      const list = (await http().get(api('/users?pageSize=200')).set(bearer(admin)).expect(200)).body.items;
      const dana = list.find((u: any) => u.email === 'agent.desk@example.test');
      expect(dana.groups.map((g: any) => g.name)).toContain('Service Desk');
    });
  });

  describe('adding several at once', () => {
    it('adds the good rows and explains each bad one, without letting one bad row block the rest', async () => {
      const existing = unique();
      await http().post(api('/users')).set(bearer(admin)).send({ email: existing, name: 'Already Here', role: 'END_USER' }).expect(201);
      const a = unique(), b = unique(), c = unique();
      const r = await http().post(api('/users/bulk')).set(bearer(admin)).send({
        users: [
          { email: a, name: 'Anita Rao' },
          { email: b, name: 'Ben Cole', role: 'agent', department: 'Cohort 7' },
          { email: a, name: 'Anita Again' }, // listed twice
          { email: 'nope', name: 'Bad Email' },
          { email: c, name: '' }, // no name
          { email: unique(), name: 'Wrong Role', role: 'wizard' },
          { email: existing, name: 'Duplicate' }, // already in the system
          { email: unique(), name: 'Cleo Park', role: 'Manager' },
        ],
      }).expect(200);
      expect(r.body).toMatchObject({ created: 3, failed: 5 });
      const ok = r.body.results.filter((x: any) => x.ok);
      expect(ok.map((x: any) => x.row)).toEqual([1, 2, 8]);
      expect(ok.every((x: any) => x.temporaryPassword?.length === 20)).toBe(true);
      const why = Object.fromEntries(r.body.results.filter((x: any) => !x.ok).map((x: any) => [x.row, x.error]));
      expect(why[3]).toMatch(/twice/i);
      expect(why[4]).toMatch(/valid email/i);
      expect(why[5]).toMatch(/name is required/i);
      expect(why[6]).toMatch(/unknown role/i);
      expect(why[7]).toMatch(/already exists/i);

      const users = (await http().get(api('/users?pageSize=200')).set(bearer(admin))).body.items;
      expect(users.find((u: any) => u.email === b).role).toBe('AGENT');
      expect(users.find((u: any) => u.name === 'Cleo Park').role).toBe('MANAGER');
      expect(users.find((u: any) => u.email === a).role).toBe('END_USER'); // default
      await login(a, ok[0].temporaryPassword).expect(200);
    });
    it('refuses silly sizes', async () => {
      await http().post(api('/users/bulk')).set(bearer(admin)).send({ users: Array.from({ length: 201 }, (_, i) => ({ email: `x${i}@example.test`, name: 'x' })) }).expect(400);
      await http().post(api('/users/bulk')).set(bearer(admin)).send({ users: 'nope' }).expect(400);
    });
  });

  describe('deactivating and reactivating', () => {
    it('blocks sign-in at once, and restores it on reactivation', async () => {
      const email = unique();
      const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name: 'Leaver', role: 'END_USER', password: NEW_PW }).expect(201);
      const s = await login(email, NEW_PW).expect(200);
      await http().patch(api(`/users/${r.body.id}`)).set(bearer(admin)).send({ active: false }).expect(200);
      await http().get(api('/auth/me')).set(bearer(s.body.accessToken)).expect(401);
      await login(email, NEW_PW).expect(401);
      await http().patch(api(`/users/${r.body.id}`)).set(bearer(admin)).send({ active: true }).expect(200);
      await login(email, NEW_PW).expect(200);
    });
  });
});
