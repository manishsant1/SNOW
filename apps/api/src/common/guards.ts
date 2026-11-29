import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { UserStateService } from '../auth/user-state.service';
import { ALLOW_PENDING_PASSWORD_CHANGE, hasRole, IS_PUBLIC, ROLES } from './auth.decorators';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private reflector: Reflector, private state: UserStateService) {}

  async canActivate(ctx: ExecutionContext) {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing bearer token');

    let p: { sub: string; email: string; tv?: number };
    try {
      p = await this.jwt.verifyAsync(header.slice(7), { secret: process.env.JWT_ACCESS_SECRET });
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    // The token proves who; the database says what they may do right now.
    const s = await this.state.get(p.sub);
    if (!s || !s.active || s.tokenVersion !== p.tv) throw new UnauthorizedException('Your session has ended. Please sign in again.');
    req.user = { id: p.sub, email: p.email, role: s.role, groupIds: s.groupIds };

    if (s.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_PASSWORD_CHANGE, targets)) {
      throw new ForbiddenException({ message: 'You must change your password before continuing.', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(ctx: ExecutionContext) {
    const min = this.reflector.getAllAndOverride<Role>(ROLES, [ctx.getHandler(), ctx.getClass()]);
    if (!min) return true;
    const user = ctx.switchToHttp().getRequest().user;
    if (!user || !hasRole(user, min)) throw new ForbiddenException(`Requires role ${min} or higher`);
    return true;
  }
}
