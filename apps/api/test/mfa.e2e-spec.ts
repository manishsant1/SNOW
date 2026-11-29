import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { MFA_MAX_FAILURES } from '../src/auth/mfa.service';
import { totp } from '../src/auth/totp';
import { configure } from '../src/main';

const PREFIX = 'mfa-e2e-';
const PASSWORD = 'Str0ng-test-pass!';

describe('multi-factor authentication (e2e)', () => {
  let app: INestApplication;
  let admin: string;
  const prisma = new PrismaClient();
  const http = () => request(app.getHttpServer());
  const api = (p: string) => `/api/v1${p}`;
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const cookieOf = (r: request.Response) => ((r.headers['set-cookie'] as unknown as string[]) ?? []).find((c) => c.startsWith('refresh_token='));

  async function newUser(role = 'END_USER') {
    const email = `${PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;
    const r = await http().post(api('/users')).set(bearer(admin)).send({ email, name: 'MFA Tester', password: PASSWORD, role }).expect(201);
    return { id: r.body.id as string, email };
  }
  const login = (email: string) => http().post(api('/auth/login')).send({ email, password: PASSWORD });

  /** Enrolls MFA for a user and returns what a real user would hold: the secret and the recovery codes. */
  async function enrol(email: string) {
    const token = (await login(email).expect(200)).body.accessToken;
    const { secret } = (await http().post(api('/auth/mfa/setup')).set(bearer(token)).expect(200)).body;
    const { recoveryCodes } = (await http().post(api('/auth/mfa/enable')).set(bearer(token)).send({ code: totp(secret, Date.now()) }).expect(200)).body;
    return { secret: secret as string, recoveryCodes: recoveryCodes as string[], token: token as string };
  }
  /** A currently valid code that has not been used yet (in real life: wait for the next 30s step). */
  async function freshCode(userId: string, secret: string) {
    await prisma.user.update({ where: { id: userId }, data: { mfaLastStep: null } });
    return totp(secret, Date.now());
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
    admin = (await http().post(api('/auth/login')).send({ email: 'admin@example.test', password: 'Passw0rd!' })).body.accessToken;
  });

  afterEach(() => { delete process.env.MFA_REQUIRED_ROLES; });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } }); // cascades tokens and recovery codes
    await prisma.$disconnect();
    await app.close();
  });

  describe('enrolment', () => {
    it('needs a sign-in, shows a secret and QR URL, and only switches on with a correct code', async () => {
      const u = await newUser();
      await http().post(api('/auth/mfa/setup')).expect(401);
      const token = (await login(u.email).expect(200)).body.accessToken;
      expect((await http().get(api('/auth/mfa/status')).set(bearer(token)).expect(200)).body).toMatchObject({ enabled: false, recoveryCodesRemaining: 0 });

      const setup = (await http().post(api('/auth/mfa/setup')).set(bearer(token)).expect(200)).body;
      expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(setup.otpauthUrl).toContain(`secret=${setup.secret}`);
      expect(setup.otpauthUrl).toContain(encodeURIComponent(u.email));

      await http().post(api('/auth/mfa/enable')).set(bearer(token)).send({ code: '000000' }).expect(400);
      expect((await http().get(api('/auth/mfa/status')).set(bearer(token))).body.enabled).toBe(false); // wrong code changed nothing

      const done = (await http().post(api('/auth/mfa/enable')).set(bearer(token)).send({ code: totp(setup.secret, Date.now()) }).expect(200)).body;
      expect(done.recoveryCodes).toHaveLength(10);
      expect((await http().get(api('/auth/mfa/status')).set(bearer(token))).body).toMatchObject({ enabled: true, recoveryCodesRemaining: 10 });
      await http().post(api('/auth/mfa/setup')).set(bearer(token)).expect(409); // already on
    });

    it('stores the secret encrypted, and never returns secrets or recovery hashes from the API', async () => {
      const u = await newUser();
      const { secret, recoveryCodes } = await enrol(u.email);
      const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
      expect(row.mfaSecret).toBeTruthy();
      expect(row.mfaSecret).not.toContain(secret); // encrypted at rest
      const hashes = await prisma.recoveryCode.findMany({ where: { userId: u.id } });
      expect(hashes.some((h) => recoveryCodes.some((c) => h.codeHash.includes(c.replace(/-/g, ''))))).toBe(false); // hashed

      const list = await http().get(api('/users?pageSize=200')).set(bearer(admin)).expect(200);
      expect(list.body.items.find((x: any) => x.id === u.id).mfaEnabled).toBe(true);
      const blob = JSON.stringify(list.body) + JSON.stringify((await http().get(api('/auth/me')).set(bearer(admin))).body);
      expect(blob).not.toMatch(/mfaSecret|mfaPendingSecret|codeHash/);
    });
  });

  describe('signing in with MFA', () => {
    it('asks for the code after the password, and the half-finished login is not a usable token', async () => {
      const u = await newUser();
      const { secret } = await enrol(u.email);
      const step1 = await login(u.email).expect(200);
      expect(step1.body).toMatchObject({ mfaRequired: true });
      expect(step1.body.accessToken).toBeUndefined();
      expect(cookieOf(step1)).toBeUndefined(); // no session cookie yet

      // The mfaToken must not work as an API token
      await http().get(api('/auth/me')).set(bearer(step1.body.mfaToken)).expect(401);
      await http().get(api('/incidents')).set(bearer(step1.body.mfaToken)).expect(401);

      await http().post(api('/auth/mfa/verify')).send({ mfaToken: step1.body.mfaToken, code: '123456' }).expect(401);
      const ok = await http().post(api('/auth/mfa/verify')).send({ mfaToken: step1.body.mfaToken, code: await freshCode(u.id, secret) }).expect(200);
      expect(ok.body.accessToken).toBeTruthy();
      expect(cookieOf(ok)).toContain('HttpOnly');
      expect((await http().get(api('/auth/me')).set(bearer(ok.body.accessToken)).expect(200)).body).toMatchObject({ email: u.email, mfaEnabled: true });
    });

    it('rejects a replayed code: each code works once', async () => {
      const u = await newUser();
      const { secret } = await enrol(u.email);
      const code = await freshCode(u.id, secret);
      const a = (await login(u.email)).body.mfaToken;
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: a, code }).expect(200);
      const b = (await login(u.email)).body.mfaToken;
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: b, code }).expect(401); // same code again
    });

    it('rejects tokens of the wrong kind, garbage, and requests with no proof', async () => {
      const u = await newUser();
      await enrol(u.email);
      const verifyToken = (await login(u.email)).body.mfaToken;
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: 'garbage', code: '123456' }).expect(401);
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: verifyToken }).expect(400);
      // a verify-token cannot be used to enrol (different purpose)
      await http().post(api('/auth/mfa/setup')).send({ mfaToken: verifyToken }).expect(401);
    });

    it('locks the second step after repeated wrong codes, even for the right code, then recovers', async () => {
      const u = await newUser();
      const { secret } = await enrol(u.email);
      const t = (await login(u.email)).body.mfaToken;
      for (let i = 0; i < MFA_MAX_FAILURES; i++) await http().post(api('/auth/mfa/verify')).send({ mfaToken: t, code: '000000' }).expect(401);
      const locked = await http().post(api('/auth/mfa/verify')).send({ mfaToken: t, code: await freshCode(u.id, secret) }).expect(429);
      expect(locked.body.message).toMatch(/try again in/i);
      const audit = (await http().get(api(`/audit/User/${u.id}`)).set(bearer(admin))).body.map((a: any) => a.action);
      expect(audit).toEqual(expect.arrayContaining(['mfa_failed', 'mfa_locked']));

      await prisma.user.update({ where: { id: u.id }, data: { mfaLockedUntil: new Date(Date.now() - 1000) } }); // time passes
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: t, code: await freshCode(u.id, secret) }).expect(200);
    });
  });

  describe('recovery codes', () => {
    it('sign you in once each, and are counted', async () => {
      const u = await newUser();
      const { recoveryCodes } = await enrol(u.email);
      const t1 = (await login(u.email)).body.mfaToken;
      const ok = await http().post(api('/auth/mfa/verify')).send({ mfaToken: t1, recoveryCode: recoveryCodes[0].toUpperCase() }).expect(200); // case-insensitive
      const t2 = (await login(u.email)).body.mfaToken;
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: t2, recoveryCode: recoveryCodes[0] }).expect(401); // already used
      expect((await http().get(api('/auth/mfa/status')).set(bearer(ok.body.accessToken))).body.recoveryCodesRemaining).toBe(9);
    });

    it('can be regenerated with a valid code, which invalidates the old ones', async () => {
      const u = await newUser();
      const { secret, recoveryCodes, token } = await enrol(u.email);
      await http().post(api('/auth/mfa/recovery-codes')).set(bearer(token)).send({ code: '000000' }).expect(401);
      const fresh = (await http().post(api('/auth/mfa/recovery-codes')).set(bearer(token)).send({ code: await freshCode(u.id, secret) }).expect(200)).body.recoveryCodes;
      expect(fresh).toHaveLength(10);
      const t = (await login(u.email)).body.mfaToken;
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: t, recoveryCode: recoveryCodes[1] }).expect(401);
      await http().post(api('/auth/mfa/verify')).send({ mfaToken: t, recoveryCode: fresh[1] }).expect(200);
    });
  });

  describe('turning it off', () => {
    it('needs the password and a valid code', async () => {
      const u = await newUser();
      const { secret, token } = await enrol(u.email);
      await http().post(api('/auth/mfa/disable')).set(bearer(token)).send({ password: 'wrong-password', code: await freshCode(u.id, secret) }).expect(401);
      await http().post(api('/auth/mfa/disable')).set(bearer(token)).send({ password: PASSWORD, code: '000000' }).expect(401);
      await http().post(api('/auth/mfa/disable')).set(bearer(token)).send({ password: PASSWORD, code: await freshCode(u.id, secret) }).expect(204);
      expect((await login(u.email).expect(200)).body.accessToken).toBeTruthy(); // password alone works again
      expect(await prisma.recoveryCode.count({ where: { userId: u.id } })).toBe(0);
    });

    it('is refused for roles that must use MFA', async () => {
      const u = await newUser();
      const { secret, token } = await enrol(u.email);
      process.env.MFA_REQUIRED_ROLES = 'END_USER';
      await http().post(api('/auth/mfa/disable')).set(bearer(token)).send({ password: PASSWORD, code: await freshCode(u.id, secret) }).expect(403);
    });
  });

  describe('enforcement by role (MFA_REQUIRED_ROLES)', () => {
    it('makes a required role enrol at sign-in, and that completes the sign-in', async () => {
      const u = await newUser();
      process.env.MFA_REQUIRED_ROLES = 'END_USER';
      const step1 = (await login(u.email).expect(200)).body;
      expect(step1).toMatchObject({ mfaSetupRequired: true });
      expect(step1.accessToken).toBeUndefined();
      await http().get(api('/incidents')).set(bearer(step1.mfaToken)).expect(401);

      const { secret } = (await http().post(api('/auth/mfa/setup')).send({ mfaToken: step1.mfaToken }).expect(200)).body;
      await http().post(api('/auth/mfa/enable')).send({ mfaToken: step1.mfaToken, code: '000000' }).expect(400);
      const done = await http().post(api('/auth/mfa/enable')).send({ mfaToken: step1.mfaToken, code: totp(secret, Date.now()) }).expect(200);
      expect(done.body.recoveryCodes).toHaveLength(10);
      expect(done.body.accessToken).toBeTruthy(); // signed in
      expect(cookieOf(done)).toBeTruthy();
      expect((await http().get(api('/auth/me')).set(bearer(done.body.accessToken))).body.mfaRequired).toBe(true);
    });

    it('does not let an old password-only session keep refreshing once MFA becomes mandatory', async () => {
      const u = await newUser();
      const r = await login(u.email).expect(200);
      const cookie = cookieOf(r)!.split(';')[0];
      process.env.MFA_REQUIRED_ROLES = 'END_USER';
      await http().post(api('/auth/refresh')).set('Cookie', cookie).expect(401);
    });

    it('leaves other roles alone', async () => {
      const u = await newUser('AGENT');
      process.env.MFA_REQUIRED_ROLES = 'ADMIN,MANAGER';
      expect((await login(u.email).expect(200)).body.accessToken).toBeTruthy();
    });
  });

  describe('administration', () => {
    it('an admin can reset a locked-out user, which also signs them out everywhere', async () => {
      const u = await newUser();
      const { secret, token } = await enrol(u.email);
      // a real signed-in session (with a refresh cookie), obtained through both steps
      const t = (await login(u.email)).body.mfaToken;
      const session = await http().post(api('/auth/mfa/verify')).send({ mfaToken: t, code: await freshCode(u.id, secret) }).expect(200);
      const cookie = cookieOf(session)!.split(';')[0];

      await http().post(api(`/users/${u.id}/mfa/reset`)).set(bearer(token)).expect(403); // not an admin
      await http().post(api(`/users/${u.id}/mfa/reset`)).set(bearer(admin)).expect(204);

      await http().post(api('/auth/refresh')).set('Cookie', cookie).expect(401); // old session is gone
      expect((await login(u.email).expect(200)).body.accessToken).toBeTruthy(); // password alone works again
      expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).mfaEnabled).toBe(false);
      const audit = (await http().get(api(`/audit/User/${u.id}`)).set(bearer(admin))).body.map((x: any) => x.action);
      expect(audit).toContain('mfa_reset');
    });
  });
});
