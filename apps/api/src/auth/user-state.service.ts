import { Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface UserState {
  active: boolean;
  role: Role;
  tokenVersion: number;
  groupIds: string[];
  mustChangePassword: boolean;
}

const TTL_MS = 10_000;

/**
 * What the API needs to know about a user on every request, read from the database and cached for a few seconds.
 *
 * Access tokens used to carry role and groups, so a deactivated user, a demoted admin or a changed group membership kept
 * working until the token expired (up to 15 minutes). Now the token only proves identity; role, groups, active state and
 * the token version come from here. A change made through this server invalidates the cache immediately; on other
 * instances it applies within TTL_MS.
 */
@Injectable()
export class UserStateService {
  private cache = new Map<string, { at: number; state: UserState | null }>();

  constructor(private prisma: PrismaService) {}

  async get(userId: string): Promise<UserState | null> {
    const hit = this.cache.get(userId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.state;
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { active: true, role: true, tokenVersion: true, mustChangePassword: true, memberships: { select: { groupId: true } } },
    });
    const state: UserState | null = u && { active: u.active, role: u.role, tokenVersion: u.tokenVersion, mustChangePassword: u.mustChangePassword, groupIds: u.memberships.map((m) => m.groupId) };
    this.cache.set(userId, { at: Date.now(), state });
    if (this.cache.size > 5000) this.cache.clear(); // bound memory
    return state;
  }

  invalidate(userId: string) {
    this.cache.delete(userId);
  }

  /** Sign a user out of everything: every access token stops working now, every refresh token is revoked. */
  async revokeAll(userId: string) {
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } }),
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    this.invalidate(userId);
  }
}
