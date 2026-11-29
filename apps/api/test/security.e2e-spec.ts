import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { LOGIN_MAX_FAILURES } from '../src/auth/auth.service';
import { configure } from '../src/main';

const PREFIX = 'sec-e2e-';
const PASSWORD = 'Tulips-harbour-bicycle-77';
const NEW_PASSWORD = 'Marmalade-lighthouse-canoe-31';

describe('authentication hardening (e2e)', () => {
  let app: INestApplication;
  let admin: string;
  const prisma = new PrismaClient();
  const http = () => request(app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const cookieOf = (r: request.Response) => (((r.headers['set-cookie'] as unknown as string[]) ?? []).find((c) => c.startsWith('refresh_token=')) ?? '').split(';')[0];
  const login = (email: string, password = PASSWORD) => http().post(api('/auth/login')).send({ email, password });

  async function newUser(role = 'END_USER', name = 'Sec Tester') {
    const email = `${PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name, password: PASSWORD, role }).expect(201);
    return { id: r.body.id as string, email };
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
    admin = (await login('admin@example.test', 'Passw0rd!')).body.accessToken;
  });
  afterEach(() => { for (const k of ['AUTH_RATE_LIMIT', 'DISABLE_DEMO_LOGINS', 'BCRYPT_COST']) delete process.env[k]; });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
    await prisma.$disconnect();
    await app.close();
  });

  describe('password guessing', () => {
    it('locks an account after repeated failures, even for the right password, then recovers', async () => {
      const u = await newUser();
      for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await login(u.email, 'wrong-password-123').expect(401);
      const locked = await login(u.email).expect(429);
      expect(locked.body.message).toMatch(/try again in/i);
      expect(((await http().get(api(`/audit/User/${u.id}`)).set(bearer(admin))).body as any[]).map((a) => a.action)).toEqual(expect.arrayContaining(['login_failed', 'login_locked']));

      await prisma.user.update({ where: { id: u.id }, data: { loginLockedUntil: new Date(Date.now() - 1000) } }); // time passes
      expect((await login(u.email).expect(200)).body.accessToken).toBeTruthy();
    });

    it('a good sign-in clears earlier failures', async () => {
      const u = await newUser();
      for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) await login(u.email, 'nope-nope-nope').expect(401);
      await login(u.email).expect(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).loginFailures).toBe(0);
      for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) await login(u.email, 'nope-nope-nope').expect(401);
      await login(u.email).expect(200); // still not locked: the counter restarted
    });

    it('answers unknown emails and wrong passwords identically (no account discovery)', async () => {
      const u = await newUser();
      const wrong = await login(u.email, 'wrong-password-123').expect(401);
      const unknown = await login(`${PREFIX}nobody@example.test`, 'wrong-password-123').expect(401);
      expect(unknown.body).toEqual(wrong.body);
    });

    it('rate limits sign-in requests per client address', async () => {
      process.env.AUTH_RATE_LIMIT = '4';
      const u = await newUser();
      const results: number[] = [];
      let last: request.Response | undefined;
      for (let i = 0; i < 7; i++) { last = await login(u.email); results.push(last.status); }
      expect(results.slice(0, 4).every((s) => s === 200)).toBe(true);
      expect(results.slice(4)).toContain(429);
      expect(last!.headers['retry-after']).toBeDefined();
      expect(last!.body.message).toMatch(/too many attempts/i);
    });
  });

  describe('passwords', () => {
    it('rejects weak passwords when an admin creates a user, listing every problem', async () => {
      const r = await http().post(api('/users')).set(bearer(admin)).send({ email: `${PREFIX}weak@example.test`, name: 'Weak', password: 'password', role: 'END_USER' }).expect(400);
      expect(r.body.message).toMatch(/at least 12/);
      expect(r.body.message).toMatch(/too common/);
      expect(r.body.errors.length).toBeGreaterThanOrEqual(2);
    });

    it('changing your password signs every other session out at once and gives this one a fresh session', async () => {
      const u = await newUser();
      const a = await login(u.email).expect(200); // "laptop"
      const b = await login(u.email).expect(200); // "phone"
      const tokenA = a.body.accessToken;
      await http().get(api('/auth/me')).set(bearer(b.body.accessToken)).expect(200);

      await http().post(api('/auth/password')).set(bearer(tokenA)).send({ currentPassword: 'not-my-password', newPassword: NEW_PASSWORD }).expect(401);
      const weak = await http().post(api('/auth/password')).set(bearer(tokenA)).send({ currentPassword: PASSWORD, newPassword: 'short' }).expect(400);
      expect(weak.body.message).toMatch(/at least 12/);
      await http().post(api('/auth/password')).set(bearer(tokenA)).send({ currentPassword: PASSWORD, newPassword: PASSWORD }).expect(400);
      const withName = await http().post(api('/auth/password')).set(bearer(tokenA)).send({ currentPassword: PASSWORD, newPassword: 'sectester-loves-harbours' }).expect(400);
      expect(withName.body.message).toMatch(/name or email/);

      const changed = await http().post(api('/auth/password')).set(bearer(tokenA)).send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD }).expect(200);
      expect(changed.body.accessToken).toBeTruthy();
      expect(cookieOf(changed)).toBeTruthy();

      // everything issued before the change is dead immediately, not after 15 minutes
      await http().get(api('/auth/me')).set(bearer(tokenA)).expect(401);
      await http().get(api('/auth/me')).set(bearer(b.body.accessToken)).expect(401);
      await http().post(api('/auth/refresh')).set('Cookie', cookieOf(b)).expect(401);
      // this device carries on
      await http().get(api('/auth/me')).set(bearer(changed.body.accessToken)).expect(200);

      await login(u.email, PASSWORD).expect(401);
      await login(u.email, NEW_PASSWORD).expect(200);
      expect(((await http().get(api(`/audit/User/${u.id}`)).set(bearer(admin))).body as any[]).map((x) => x.action)).toContain('password_changed');
    });

    it('an admin reset gives a temporary password that must be changed before anything else works', async () => {
      const u = await newUser();
      const old = await login(u.email).expect(200);
      const reset = await http().post(api(`/users/${u.id}/password-reset`)).set(bearer(admin)).expect(200);
      const temp = reset.body.temporaryPassword as string;
      expect(temp).toHaveLength(20);
      await http().get(api('/auth/me')).set(bearer(old.body.accessToken)).expect(401); // signed out everywhere
      await login(u.email, PASSWORD).expect(401);

      const s = await login(u.email, temp).expect(200);
      expect(s.body.user.mustChangePassword).toBe(true);
      const blocked = await http().get(api('/incidents')).set(bearer(s.body.accessToken)).expect(403);
      expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      expect((await http().get(api('/auth/me')).set(bearer(s.body.accessToken)).expect(200)).body.mustChangePassword).toBe(true); // can still see who they are

      const done = await http().post(api('/auth/password')).set(bearer(s.body.accessToken)).send({ currentPassword: temp, newPassword: NEW_PASSWORD }).expect(200);
      expect(done.body.user.mustChangePassword).toBe(false);
      await http().get(api('/incidents')).set(bearer(done.body.accessToken)).expect(200);
      await http().post(api(`/users/${u.id}/password-reset`)).set(bearer(done.body.accessToken)).expect(403); // not an admin
    });

    it('quietly upgrades an older, cheaper password hash at sign-in', async () => {
      const u = await newUser();
      await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await bcrypt.hash(PASSWORD, 4) } });
      process.env.BCRYPT_COST = '5';
      await login(u.email).expect(200);
      expect(bcrypt.getRounds((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash)).toBe(5);
      await login(u.email).expect(200); // and the new hash works
    });
  });

  describe('instant revocation', () => {
    it('deactivating a user ends their session on the next request', async () => {
      const u = await newUser('AGENT');
      const s = await login(u.email).expect(200);
      await http().get(api('/incidents')).set(bearer(s.body.accessToken)).expect(200);
      await http().patch(api(`/users/${u.id}`)).set(bearer(admin)).send({ active: false }).expect(200);
      await http().get(api('/incidents')).set(bearer(s.body.accessToken)).expect(401);
      await http().post(api('/auth/refresh')).set('Cookie', cookieOf(s)).expect(401);
      await login(u.email).expect(401);
    });

    it('a role change applies immediately, with the same token', async () => {
      const u = await newUser('AGENT');
      const s = await login(u.email).expect(200);
      await http().get(api('/users')).set(bearer(s.body.accessToken)).expect(200); // agents may list users
      await http().patch(api(`/users/${u.id}`)).set(bearer(admin)).send({ role: 'END_USER' }).expect(200);
      await http().get(api('/users')).set(bearer(s.body.accessToken)).expect(401); // demotion revokes the old session outright
      const again = await login(u.email).expect(200);
      await http().get(api('/users')).set(bearer(again.body.accessToken)).expect(403);
    });

    it('group membership changes apply at once, without waiting for the token to expire', async () => {
      const u = await newUser('AGENT');
      const s = await login(u.email).expect(200);
      const before = (await http().get(api('/groups')).set(bearer(s.body.accessToken)).expect(200)).body.items.map((g: any) => g.name);
      expect(before).not.toContain('Database Team');
      const dba = (await http().get(api('/groups')).set(bearer(admin))).body.items.find((g: any) => g.name === 'Database Team');
      await http().post(api(`/groups/${dba.id}/members`)).set(bearer(admin)).send({ userId: u.id }).expect(201);
      const after = (await http().get(api('/groups')).set(bearer(s.body.accessToken)).expect(200)).body.items.map((g: any) => g.name);
      expect(after).toContain('Database Team');
    });

    it('stops an admin locking themselves out', async () => {
      const me = (await http().get(api('/auth/me')).set(bearer(admin))).body;
      await http().patch(api(`/users/${me.id}`)).set(bearer(admin)).send({ active: false }).expect(400);
      await http().patch(api(`/users/${me.id}`)).set(bearer(admin)).send({ role: 'AGENT' }).expect(400);
    });
  });

  describe('signed-in devices', () => {
    it('lists devices, flags the current one, and signs others out', async () => {
      const u = await newUser();
      const a = await http().post(api('/auth/login')).set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537').send({ email: u.email, password: PASSWORD }).expect(200);
      const b = await http().post(api('/auth/login')).set('User-Agent', 'Mozilla/5.0 (iPhone) Safari/604').send({ email: u.email, password: PASSWORD }).expect(200);
      const list = (await http().get(api('/auth/sessions')).set(bearer(a.body.accessToken)).set('Cookie', cookieOf(a)).expect(200)).body;
      expect(list).toHaveLength(2);
      expect(list.filter((d: any) => d.current)).toHaveLength(1);
      expect(list.find((d: any) => d.current).userAgent).toContain('Chrome');

      const other = list.find((d: any) => !d.current);
      await http().delete(api(`/auth/sessions/${other.id}`)).set(bearer(a.body.accessToken)).expect(200);
      await http().post(api('/auth/refresh')).set('Cookie', cookieOf(b)).expect(401);
      expect((await http().get(api('/auth/sessions')).set(bearer(a.body.accessToken)).set('Cookie', cookieOf(a))).body).toHaveLength(1);

      const c = await login(u.email).expect(200);
      const r = await http().post(api('/auth/sessions/revoke-others')).set(bearer(a.body.accessToken)).set('Cookie', cookieOf(a)).expect(200);
      expect(r.body.revoked).toBeGreaterThanOrEqual(1);
      await http().post(api('/auth/refresh')).set('Cookie', cookieOf(c)).expect(401);
      await http().post(api('/auth/refresh')).set('Cookie', cookieOf(a)).expect(200); // this device is untouched
    });

    it("never shows another user's devices", async () => {
      const u = await newUser();
      const v = await newUser();
      const a = await login(u.email);
      const b = await login(v.email);
      const mine = (await http().get(api('/auth/sessions')).set(bearer(a.body.accessToken))).body;
      await http().delete(api(`/auth/sessions/${mine[0].id}`)).set(bearer(b.body.accessToken)).expect(200); // someone else's id: nothing happens
      await http().post(api('/auth/refresh')).set('Cookie', cookieOf(a)).expect(200);
    });
  });

  describe('HTTP hardening', () => {
    it('sends security headers and a strict content policy, and hides the framework', async () => {
      const r = await http().get(api('/health')).expect(200);
      const csp = r.headers['content-security-policy'];
      expect(csp).toContain("script-src 'self'");
      expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/); // no inline scripts
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['strict-transport-security']).toBeDefined();
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['x-powered-by']).toBeUndefined();
      expect(r.headers['x-frame-options']).toBeDefined();
    });

    it('refuses cookie-based requests that come from another site', async () => {
      await http().post(api('/auth/refresh')).set('Origin', 'https://evil.example').expect(403);
      await http().post(api('/auth/logout')).set('Origin', 'https://evil.example').expect(403);
      await http().post(api('/auth/refresh')).set('Sec-Fetch-Site', 'cross-site').expect(403);
      await http().post(api('/auth/refresh')).expect(401); // no Origin header (not a browser): reaches the handler
      await http().post(api('/auth/refresh')).set('Origin', 'http://localhost:5173').expect(401); // the configured web origin is allowed
    });
  });

  describe('demo accounts', () => {
    it('can be switched off for production, and the sign-in page is told', async () => {
      expect((await http().get(api('/auth/config')).expect(200)).body.demoAccounts).toBe(true);
      process.env.DISABLE_DEMO_LOGINS = '1';
      expect((await http().get(api('/auth/config')).expect(200)).body).toMatchObject({ demoAccounts: false, passwordMinLength: 12 });
      await login('admin@example.test', 'Passw0rd!').expect(401); // right password, but demo sign-in is off
      const real = await newUser(); // an account on a real-looking domain is unaffected
      await prisma.user.update({ where: { id: real.id }, data: { email: `${PREFIX}${Date.now()}@company.test` } });
      const row = await prisma.user.findUniqueOrThrow({ where: { id: real.id } });
      expect((await login(row.email).expect(200)).body.accessToken).toBeTruthy();
    });
  });
});
