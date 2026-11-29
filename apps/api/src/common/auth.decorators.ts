import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Role } from '@prisma/client';

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Routes a user may call even while a password change is pending (so they can actually change it). */
export const ALLOW_PENDING_PASSWORD_CHANGE = 'allowPendingPasswordChange';
export const AllowPendingPasswordChange = () => SetMetadata(ALLOW_PENDING_PASSWORD_CHANGE, true);

export const ROLES = 'roles';
/** Minimum role required (hierarchy: END_USER < AGENT < MANAGER < ADMIN). */
export const MinRole = (role: Role) => SetMetadata(ROLES, role);

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  groupIds: string[];
}

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user,
);

export const ROLE_RANK: Record<Role, number> = { END_USER: 0, AGENT: 1, MANAGER: 2, ADMIN: 3 };
export const hasRole = (u: { role: Role }, min: Role) => ROLE_RANK[u.role] >= ROLE_RANK[min];
