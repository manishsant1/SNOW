import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role, User } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { counter } from '../telemetry/telemetry';
import { UserStateService } from './user-state.service';
import {
  decryptSecret, encryptSecret, generateRecoveryCodes, generateSecret, hashRecoveryCode, otpauthUrl, verifyTotp,
} from './totp';

const mfaEvents = counter('itsm.auth.mfa', 'MFA events');

export const MFA_MAX_FAILURES = 5;
export const MFA_LOCK_MS = 5 * 60_000;
const MFA_TOKEN_TTL = '5m';
type Purpose = 'mfa-verify' | 'mfa-setup';

/** Roles that must use MFA, from MFA_REQUIRED_ROLES="ADMIN,MANAGER". Read per call so it can change without a redeploy of code. */
export const mfaRequiredFor = (role: Role | string) =>
  (process.env.MFA_REQUIRED_ROLES ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean).includes(String(role));

export interface Proof { code?: string; recoveryCode?: string }

@Injectable()
export class MfaService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private audit: AuditService, private state: UserStateService) {}

  // ───────── short-lived tokens for the half-finished login ─────────
  /**
   * Signed with a different key from access tokens, so a token issued before the second factor can never be
   * accepted as an API bearer token (the access guard rejects it: wrong signature).
   */
  private key = () => `${process.env.JWT_ACCESS_SECRET}:mfa`;

  signToken(userId: string, purpose: Purpose) {
    return this.jwt.signAsync({ sub: userId, purpose }, { secret: this.key(), expiresIn: MFA_TOKEN_TTL });
  }

  async readToken(token: string | undefined, purpose: Purpose): Promise<string> {
    try {
      const p = await this.jwt.verifyAsync(token ?? '', { secret: this.key() });
      if (p.purpose !== purpose) throw new Error('wrong purpose');
      return p.sub as string;
    } catch {
      throw new UnauthorizedException('Your sign-in session expired. Please sign in again.');
    }
  }

  // ───────── status and enrolment ─────────
  async status(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return {
      enabled: u.mfaEnabled,
      enrolledAt: u.mfaEnrolledAt,
      requiredByPolicy: mfaRequiredFor(u.role),
      recoveryCodesRemaining: u.mfaEnabled ? await this.prisma.recoveryCode.count({ where: { userId, usedAt: null } }) : 0,
    };
  }

  /** Starts enrolment: makes a fresh secret, stored encrypted as "pending" until a valid code proves the app has it. */
  async beginSetup(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.mfaEnabled) throw new ConflictException('Multi-factor authentication is already on. Turn it off first to re-enrol.');
    const secret = generateSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { mfaPendingSecret: encryptSecret(secret) } });
    return { secret, otpauthUrl: otpauthUrl(secret, u.email, process.env.MFA_ISSUER ?? 'ITSM Platform') };
  }

  /** Finishes enrolment. Returns the recovery codes: the only time they are ever shown. */
  async confirmSetup(userId: string, code: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.mfaEnabled) throw new ConflictException('Multi-factor authentication is already on.');
    if (!u.mfaPendingSecret) throw new BadRequestException('Start the setup first.');
    this.assertNotLocked(u);
    const step = verifyTotp(decryptSecret(u.mfaPendingSecret), code, Date.now());
    if (step === null) {
      await this.recordFailure(u, 'setup');
      throw new BadRequestException('That code is not correct. Check the time on your phone and try the next code.');
    }
    const codes = generateRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { mfaEnabled: true, mfaSecret: u.mfaPendingSecret, mfaPendingSecret: null, mfaEnrolledAt: new Date(), mfaLastStep: step, mfaFailures: 0, mfaLockedUntil: null },
      }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })) }),
    ]);
    await this.audit.record('User', userId, 'mfa_enabled', userId);
    mfaEvents.add(1, { event: 'enabled' });
    return { recoveryCodes: codes };
  }

  // ───────── proving possession of the second factor ─────────
  private assertNotLocked(u: Pick<User, 'mfaLockedUntil'>) {
    if (u.mfaLockedUntil && u.mfaLockedUntil > new Date()) {
      const mins = Math.ceil((+u.mfaLockedUntil - Date.now()) / 60_000);
      throw new HttpException(`Too many incorrect codes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async recordFailure(u: User, where: string) {
    const failures = u.mfaFailures + 1;
    const lock = failures >= MFA_MAX_FAILURES;
    await this.prisma.user.update({
      where: { id: u.id },
      data: lock ? { mfaFailures: 0, mfaLockedUntil: new Date(Date.now() + MFA_LOCK_MS) } : { mfaFailures: failures },
    });
    await this.audit.record('User', u.id, lock ? 'mfa_locked' : 'mfa_failed', u.id, { where: { from: null, to: where } });
    mfaEvents.add(1, { event: lock ? 'locked' : 'failed' });
  }

  /**
   * Checks an authenticator code or a recovery code. Enforces the attempt limit, and makes each code single-use:
   * a TOTP step is accepted only if newer than the last one used, and a recovery code is consumed atomically.
   * Throws on failure; resolves when the proof is good.
   */
  async checkProof(userId: string, proof: Proof): Promise<User> {
    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u || !u.active || !u.mfaEnabled || !u.mfaSecret) throw new UnauthorizedException('Invalid or expired sign-in.');
    this.assertNotLocked(u);

    if (proof.code) {
      const step = verifyTotp(decryptSecret(u.mfaSecret), proof.code, Date.now());
      if (step !== null) {
        const won = await this.prisma.user.updateMany({
          where: { id: u.id, OR: [{ mfaLastStep: null }, { mfaLastStep: { lt: step } }] },
          data: { mfaLastStep: step, mfaFailures: 0, mfaLockedUntil: null },
        });
        if (won.count) return u;
      }
    } else if (proof.recoveryCode) {
      const used = await this.prisma.recoveryCode.updateMany({
        where: { userId: u.id, codeHash: hashRecoveryCode(proof.recoveryCode), usedAt: null },
        data: { usedAt: new Date() },
      });
      if (used.count) {
        await this.prisma.user.update({ where: { id: u.id }, data: { mfaFailures: 0, mfaLockedUntil: null } });
        await this.audit.record('User', u.id, 'mfa_recovery_used', u.id);
        mfaEvents.add(1, { event: 'recovery_used' });
        return u;
      }
    } else {
      throw new BadRequestException('Enter the 6-digit code from your authenticator app, or a recovery code.');
    }
    await this.recordFailure(u, 'verify');
    throw new UnauthorizedException('That code is not correct, or was already used.');
  }

  /** Second step of sign-in. Returns the user so the caller can start the session. */
  async completeLogin(mfaToken: string, proof: Proof): Promise<User> {
    const userId = await this.readToken(mfaToken, 'mfa-verify');
    const u = await this.checkProof(userId, proof);
    await this.audit.record('User', u.id, 'login', u.id, { mfa: { from: null, to: true } });
    mfaEvents.add(1, { event: 'verified' });
    return u;
  }

  // ───────── turning it off, recovery codes, admin reset ─────────
  async disable(userId: string, password: string, proof: Proof) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await bcrypt.compare(password, u.passwordHash))) throw new UnauthorizedException('Your password is not correct.');
    if (mfaRequiredFor(u.role)) throw new ForbiddenException('Your organisation requires multi-factor authentication for your role.');
    await this.checkProof(userId, proof);
    await this.clear(userId);
    await this.audit.record('User', userId, 'mfa_disabled', userId);
    mfaEvents.add(1, { event: 'disabled' });
  }

  async regenerateRecoveryCodes(userId: string, proof: Proof) {
    await this.checkProof(userId, proof);
    const codes = generateRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })) }),
    ]);
    await this.audit.record('User', userId, 'mfa_recovery_codes_regenerated', userId);
    return { recoveryCodes: codes };
  }

  /** An administrator clears a user's MFA (lost phone and recovery codes) and signs them out everywhere. */
  async adminReset(targetId: string, actorId: string) {
    const exists = await this.prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!exists) throw new BadRequestException('Unknown user');
    await this.clear(targetId);
    await this.state.revokeAll(targetId); // every access and refresh token stops working now
    await this.audit.record('User', targetId, 'mfa_reset', actorId);
    mfaEvents.add(1, { event: 'admin_reset' });
  }

  private async clear(userId: string) {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaEnrolledAt: null, mfaLastStep: null, mfaFailures: 0, mfaLockedUntil: null },
      }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
    ]);
  }
}
