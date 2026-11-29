import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configure } from '../src/main';

describe('Auth & RBAC (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const login = async (email: string) => {
    const r = await http().post('/api/v1/auth/login').send({ email, password: 'Passw0rd!' });
    return r;
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await configure(app);
    await app.init();
  });
  afterAll(() => app.close());

  it('rejects bad credentials', async () => {
    await http().post('/api/v1/auth/login').send({ email: 'admin@example.test', password: 'nope' }).expect(401);
  });

  it('rejects unauthenticated access', async () => {
    await http().get('/api/v1/users').expect(401);
  });

  it('logs in and returns profile', async () => {
    const r = await login('agent.desk@example.test');
    expect(r.status).toBe(200);
    const me = await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${r.body.accessToken}`).expect(200);
    expect(me.body.role).toBe('AGENT');
    expect(me.body.groups.map((g: any) => g.name)).toEqual(['Service Desk']);
  });

  it('enforces role hierarchy', async () => {
    const user = (await login('user1@example.test')).body.accessToken;
    const agent = (await login('agent.desk@example.test')).body.accessToken;
    const admin = (await login('admin@example.test')).body.accessToken;
    await http().get('/api/v1/users').set('Authorization', `Bearer ${user}`).expect(403);
    await http().get('/api/v1/users').set('Authorization', `Bearer ${agent}`).expect(200);
    await http().post('/api/v1/users').set('Authorization', `Bearer ${agent}`).send({}).expect(403);
    await http().post('/api/v1/users').set('Authorization', `Bearer ${admin}`).send({ email: 'bad' }).expect(400);
  });

  it('scopes group listing to agent membership', async () => {
    const agent = (await login('agent.net@example.test')).body.accessToken;
    const mgr = (await login('manager@example.test')).body.accessToken;
    const a = await http().get('/api/v1/groups').set('Authorization', `Bearer ${agent}`).expect(200);
    expect(a.body.items.map((g: any) => g.name)).toEqual(['Network Operations']);
    const m = await http().get('/api/v1/groups').set('Authorization', `Bearer ${mgr}`).expect(200);
    expect(m.body.total).toBeGreaterThanOrEqual(5);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const r = await login('user2@example.test');
    const cookie = (r.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    const r2 = await http().post('/api/v1/auth/refresh').set('Cookie', cookie).expect(200);
    expect(r2.body.accessToken).toBeDefined();
    const newCookie = (r2.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    // replaying the old token → reuse detected, whole family revoked
    await http().post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
    await http().post('/api/v1/auth/refresh').set('Cookie', newCookie).expect(401);
  });

  it('writes an audit trail for admin changes', async () => {
    const admin = (await login('admin@example.test')).body.accessToken;
    const email = `tmp${Date.now()}@example.test`;
    const c = await http().post('/api/v1/users').set('Authorization', `Bearer ${admin}`)
      .send({ email, name: 'Tmp', password: 'Tulips-harbour-bicycle-77', role: 'END_USER' }).expect(201);
    await http().patch(`/api/v1/users/${c.body.id}`).set('Authorization', `Bearer ${admin}`).send({ name: 'Tmp2' }).expect(200);
    const h = await http().get(`/api/v1/audit/User/${c.body.id}`).set('Authorization', `Bearer ${admin}`).expect(200);
    expect(h.body.map((a: any) => a.action).sort()).toEqual(['create', 'update']);
    expect(JSON.stringify(h.body)).not.toContain('passwordHash');
  });
});
