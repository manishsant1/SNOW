import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { counter } from '../telemetry/telemetry';

const logins = counter('itsm.auth.logins', 'Login attempts');
const ACCESS_TTL = '15m';
const REFRESH_TTL_MS = 7 * 24 * 3600 * 1000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

type PubUser = { id: string; email: string; name: string; role: string; department: string | null };

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private audit: AuditService) {}

  private async accessToken(user: { id: string; email: string; role: string }) {
    const memberships = await this.prisma.groupMember.findMany({
      where: { userId: user.id },
      select: { groupId: true },
    });
    return this.jwt.signAsync(
      { sub: user.id, email: user.email, role: user.role, groups: memberships.map((m) => m.groupId) },
      { secret: process.env.JWT_ACCESS_SECRET, expiresIn: ACCESS_TTL },
    );
  }

  private async issueRefresh(userId: string, familyId: string = randomUUID()) {
    const raw = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: { userId, tokenHash: sha(raw), familyId, expiresAt: new Date(Date.now() + REFRESH_TTL_MS) },
    });
    return raw;
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !user.active || !(await bcrypt.compare(password, user.passwordHash))) {
      logins.add(1, { result: 'failure' });
      throw new UnauthorizedException('Invalid credentials');
    }
    logins.add(1, { result: 'success' });
    await this.audit.record('User', user.id, 'login', user.id);
    return {
      user: this.publicUser(user),
      accessToken: await this.accessToken(user),
      refreshToken: await this.issueRefresh(user.id),
    };
  }

  /** Rotate: old token is revoked; presenting an already-revoked token kills the whole family. */
  async refresh(raw: string | undefined) {
    if (!raw) throw new UnauthorizedException('No refresh token');
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha(raw) }, include: { user: true } });
    if (!row) throw new UnauthorizedException('Invalid refresh token');
    if (row.revokedAt) {
      await this.prisma.refreshToken.updateMany({
        where: { familyId: row.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record('User', row.userId, 'refresh_reuse_detected', row.userId);
      throw new UnauthorizedException('Refresh token reuse detected');
    }
    if (row.expiresAt < new Date() || !row.user.active) throw new UnauthorizedException('Refresh token expired');
    await this.prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    return {
      user: this.publicUser(row.user),
      accessToken: await this.accessToken(row.user),
      refreshToken: await this.issueRefresh(row.userId, row.familyId),
    };
  }

  async logout(raw: string | undefined) {
    if (!raw) return;
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: sha(raw), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  publicUser(u: PubUser) {
    return { id: u.id, email: u.email, name: u.name, role: u.role, department: u.department };
  }
}
