import { BadRequestException, HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { counter } from '../telemetry/telemetry';
import { MfaService, mfaRequiredFor } from './mfa.service';
import { checkPassword } from './password';
import { UserStateService } from './user-state.service';

const logins = counter('itsm.auth.logins', 'Login attempts');
const ACCESS_TTL = '15m';
const REFRESH_TTL_MS = 7 * 24 * 3600 * 1000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 15 * 60_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** bcrypt work factor. 12 in production; tests use 4 so the suites stay fast. Existing hashes are upgraded at next sign-in. */
export const bcryptCost = () => Number(process.env.BCRYPT_COST ?? (process.env.NODE_ENV === 'test' ? 4 : 12));
// Compared against when the email is unknown, so unknown and wrong-password cases take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

/** Demo accounts live on the reserved test domain. Production switches their sign-in off (DISABLE_DEMO_LOGINS=1). */
export const demoLoginsDisabled = () => process.env.DISABLE_DEMO_LOGINS === '1';
const isDemo = (email: string) => email.endsWith('@example.test');

export interface ClientMeta { ip?: string; userAgent?: string }
type PubUser = { id: string; email: string; name: string; role: string; department: string | null; mfaEnabled?: boolean; mustChangePassword?: boolean };

export type LoginResult =
  | { kind: 'session'; user: ReturnType<AuthService['publicUser']>; accessToken: string; refreshToken: string }
  | { kind: 'mfa_required'; mfaToken: string } // password was right; now ask for the authenticator code
  | { kind: 'mfa_setup_required'; mfaToken: string }; // the role requires MFA and the user has not enrolled yet

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private audit: AuditService, private mfa: MfaService, private state: UserStateService) {}

  /** The token only proves identity (and which token generation it belongs to); role and groups are read fresh per request. */
  private accessToken(user: { id: string; email: string; tokenVersion: number }) {
    return this.jwt.signAsync({ sub: user.id, email: user.email, tv: user.tokenVersion }, { secret: process.env.JWT_ACCESS_SECRET, expiresIn: ACCESS_TTL });
  }

  private async issueRefresh(userId: string, familyId: string = randomUUID(), meta: ClientMeta = {}) {
    const raw = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId, tokenHash: sha(raw), familyId, expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        userAgent: meta.userAgent?.slice(0, 200), ip: meta.ip, lastUsedAt: new Date(),
      },
    });
    return raw;
  }

  async login(email: string, password: string, meta: ClientMeta = {}): Promise<LoginResult> {
    const lower = email.toLowerCase();
    const user = demoLoginsDisabled() && isDemo(lower) ? null : await this.prisma.user.findUnique({ where: { email: lower } });

    if (user?.loginLockedUntil && user.loginLockedUntil > new Date()) {
      const mins = Math.ceil((+user.loginLockedUntil - Date.now()) / 60_000);
      logins.add(1, { result: 'locked' });
      throw new HttpException(`Too many failed sign-in attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, HttpStatus.TOO_MANY_REQUESTS);
    }

    // Always run one bcrypt comparison, so response time does not reveal whether the email exists.
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.active || !ok) {
      logins.add(1, { result: 'failure' });
      if (user) await this.recordFailure(user.id, user.loginFailures, meta);
      throw new UnauthorizedException('Invalid credentials');
    }

    // Successful password: clear the failure count and quietly upgrade an older, cheaper hash.
    const cost = bcryptCost();
    const stale = bcrypt.getRounds(user.passwordHash) < cost;
    if (user.loginFailures || user.loginLockedUntil || stale) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { loginFailures: 0, loginLockedUntil: null, ...(stale ? { passwordHash: await bcrypt.hash(password, cost) } : {}) },
      });
    }

    if (user.mfaEnabled) {
      logins.add(1, { result: 'mfa_required' });
      return { kind: 'mfa_required', mfaToken: await this.mfa.signToken(user.id, 'mfa-verify') };
    }
    if (mfaRequiredFor(user.role)) {
      logins.add(1, { result: 'mfa_setup_required' });
      return { kind: 'mfa_setup_required', mfaToken: await this.mfa.signToken(user.id, 'mfa-setup') };
    }
    logins.add(1, { result: 'success' });
    await this.audit.record('User', user.id, 'login', user.id);
    return { kind: 'session', ...(await this.startSession(user, meta)) };
  }

  private async recordFailure(userId: string, failures: number, meta: ClientMeta) {
    const next = failures + 1;
    const lock = next >= LOGIN_MAX_FAILURES;
    await this.prisma.user.update({
      where: { id: userId },
      data: lock ? { loginFailures: 0, loginLockedUntil: new Date(Date.now() + LOGIN_LOCK_MS) } : { loginFailures: next },
    });
    await this.audit.record('User', userId, lock ? 'login_locked' : 'login_failed', userId, { ip: { from: null, to: meta.ip ?? null } });
    if (lock) logins.add(1, { result: 'account_locked' });
  }

  /** Issues the session (access token + refresh token) once the user is fully authenticated. */
  async startSession(user: PubUser & { tokenVersion?: number }, meta: ClientMeta = {}) {
    const tokenVersion = user.tokenVersion ?? (await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { tokenVersion: true } })).tokenVersion;
    return {
      user: this.publicUser(user),
      accessToken: await this.accessToken({ id: user.id, email: user.email, tokenVersion }),
      refreshToken: await this.issueRefresh(user.id, undefined, meta),
    };
  }

  /** Rotate: old token is revoked; presenting an already-revoked token kills the whole family. */
  async refresh(raw: string | undefined, meta: ClientMeta = {}) {
    if (!raw) throw new UnauthorizedException('No refresh token');
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha(raw) }, include: { user: true } });
    if (!row) throw new UnauthorizedException('Invalid refresh token');
    if (row.revokedAt) {
      await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record('User', row.userId, 'refresh_reuse_detected', row.userId);
      throw new UnauthorizedException('Refresh token reuse detected');
    }
    if (row.expiresAt < new Date() || !row.user.active) throw new UnauthorizedException('Refresh token expired');
    // A role that now requires MFA cannot keep an old password-only session alive.
    if (mfaRequiredFor(row.user.role) && !row.user.mfaEnabled) throw new UnauthorizedException('Multi-factor authentication is required. Please sign in again.');
    await this.prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    return {
      user: this.publicUser(row.user),
      accessToken: await this.accessToken(row.user),
      refreshToken: await this.issueRefresh(row.userId, row.familyId, { ip: meta.ip ?? row.ip ?? undefined, userAgent: meta.userAgent ?? row.userAgent ?? undefined }),
    };
  }

  async logout(raw: string | undefined) {
    if (!raw) return;
    await this.prisma.refreshToken.updateMany({ where: { tokenHash: sha(raw), revokedAt: null }, data: { revokedAt: new Date() } });
  }

  // ───────── passwords ─────────
  /** Throws a 400 listing every problem if the password is not acceptable. */
  assertPasswordOk(password: string, ctx: { email?: string; name?: string }) {
    const errors = checkPassword(password, ctx);
    if (errors.length) throw new BadRequestException({ message: errors.join(' '), errors });
  }

  /**
   * Sets a new password and signs the user out everywhere (every access token and refresh token stops working).
   * Returns a fresh session for the caller, so changing your own password does not log you out of this device.
   */
  async changePassword(userId: string, currentPassword: string, newPassword: string, meta: ClientMeta) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await bcrypt.compare(currentPassword, u.passwordHash))) {
      await this.audit.record('User', userId, 'password_change_failed', userId);
      throw new UnauthorizedException('Your current password is not correct.');
    }
    if (newPassword === currentPassword) throw new BadRequestException({ message: 'Choose a different password from your current one.', errors: ['same password'] });
    this.assertPasswordOk(newPassword, { email: u.email, name: u.name });

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(newPassword, bcryptCost()), mustChangePassword: false, passwordChangedAt: new Date(), loginFailures: 0, loginLockedUntil: null },
    });
    await this.state.revokeAll(userId);
    await this.audit.record('User', userId, 'password_changed', userId);
    const fresh = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return this.startSession(fresh, meta);
  }

  // ───────── signed-in devices ─────────
  private async currentFamily(raw: string | undefined) {
    if (!raw) return null;
    return (await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha(raw) }, select: { familyId: true, userId: true } })) ?? null;
  }

  async sessions(userId: string, raw: string | undefined) {
    const current = await this.currentFamily(raw);
    const rows = await this.prisma.refreshToken.findMany({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });
    const byFamily = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!byFamily.has(r.familyId)) byFamily.set(r.familyId, r); // newest token per device
    const started = await this.prisma.refreshToken.groupBy({ by: ['familyId'], where: { userId, familyId: { in: [...byFamily.keys()] } }, _min: { createdAt: true } });
    const since = new Map(started.map((s) => [s.familyId, s._min.createdAt]));
    return [...byFamily.values()].map((r) => ({
      id: r.familyId, userAgent: r.userAgent, ip: r.ip, signedInAt: since.get(r.familyId) ?? r.createdAt, lastActiveAt: r.lastUsedAt ?? r.createdAt,
      current: current?.familyId === r.familyId,
    }));
  }

  async revokeSession(userId: string, familyId: string) {
    const r = await this.prisma.refreshToken.updateMany({ where: { userId, familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (r.count) await this.audit.record('User', userId, 'session_revoked', userId);
    return { revoked: r.count > 0 };
  }

  /** "Sign out everywhere else": other devices lose their refresh tokens; their access tokens lapse within 15 minutes. */
  async revokeOtherSessions(userId: string, raw: string | undefined) {
    const current = await this.currentFamily(raw);
    const r = await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null, ...(current ? { familyId: { not: current.familyId } } : {}) }, data: { revokedAt: new Date() } });
    await this.audit.record('User', userId, 'sessions_revoked_others', userId);
    return { revoked: r.count };
  }

  publicUser(u: PubUser) {
    return { id: u.id, email: u.email, name: u.name, role: u.role, department: u.department, mfaEnabled: !!u.mfaEnabled, mustChangePassword: !!u.mustChangePassword };
  }
}
