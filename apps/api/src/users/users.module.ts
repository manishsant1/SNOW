import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { paged, PageQuery, skipTake } from '../common/pagination';
import { AuthModule } from '../auth/auth.module';
import { bcryptCost } from '../auth/auth.service';
import { MfaService } from '../auth/mfa.service';
import { checkPassword, generatePassword } from '../auth/password';
import { UserStateService } from '../auth/user-state.service';
import { PrismaService } from '../prisma/prisma.service';

class CreateUserDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) name: string;
  @IsString() @MinLength(1) password: string; // strength is checked by the password policy, which reports every problem
  @IsEnum(Role) role: Role;
  @IsOptional() @IsString() department?: string;
  /** Make the person choose their own password at first sign-in (use with a temporary password). */
  @IsOptional() @IsBoolean() mustChangePassword?: boolean;
}

class UpdateUserDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() department?: string;
  @IsOptional() @IsString() @MinLength(1) password?: string;
}

class UserListQuery extends PageQuery {
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsString() groupId?: string;
}

const select = { id: true, email: true, name: true, role: true, active: true, department: true, createdAt: true, mfaEnabled: true };

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private prisma: PrismaService, private audit: AuditService, private mfa: MfaService, private state: UserStateService) {}

  @Get()
  @MinRole('AGENT')
  async list(@Query() q: UserListQuery) {
    const { role, groupId } = q;
    const where = {
      email: { not: 'system@itsm.local' }, // built-in automation user
      ...(role ? { role } : {}),
      ...(groupId ? { memberships: { some: { groupId } } } : {}),
      ...(q.q
        ? { OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { email: { contains: q.q, mode: 'insensitive' as const } }] }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({ where, select, orderBy: { name: 'asc' }, ...skipTake(q) }),
      this.prisma.user.count({ where }),
    ]);
    return paged(items, total, q);
  }

  @Get(':id')
  @MinRole('AGENT')
  async get(@Param('id') id: string) {
    const u = await this.prisma.user.findUnique({ where: { id }, select });
    if (!u) throw new NotFoundException();
    return u;
  }

  private assertStrong(password: string, email: string, name: string) {
    const errors = checkPassword(password, { email, name });
    if (errors.length) throw new BadRequestException({ message: errors.join(' '), errors });
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Body() dto: CreateUserDto, @CurrentUser() actor: AuthUser) {
    const { password, ...rest } = dto;
    this.assertStrong(password, dto.email, dto.name);
    const u = await this.prisma.user.create({
      data: { ...rest, email: dto.email.toLowerCase(), passwordHash: await bcrypt.hash(password, bcryptCost()), passwordChangedAt: new Date() },
      select,
    });
    await this.audit.record('User', u.id, 'create', actor.id, diffObjects(null, u));
    return u;
  }

  @Patch(':id')
  @MinRole('ADMIN')
  async update(@Param('id') id: string, @Body() dto: UpdateUserDto, @CurrentUser() actor: AuthUser) {
    const before = await this.prisma.user.findUnique({ where: { id }, select });
    if (!before) throw new NotFoundException();
    // An admin cannot remove their own access by accident.
    if (id === actor.id && (dto.active === false || (dto.role && dto.role !== 'ADMIN'))) {
      throw new BadRequestException('You cannot deactivate yourself or remove your own admin role.');
    }
    const { password, ...rest } = dto;
    if (password) this.assertStrong(password, before.email, dto.name ?? before.name);
    const after = await this.prisma.user.update({
      where: { id },
      data: { ...rest, ...(password ? { passwordHash: await bcrypt.hash(password, bcryptCost()), passwordChangedAt: new Date() } : {}) },
      select,
    });
    const diff: Record<string, unknown> = diffObjects(before, after);
    if (password) diff.password = { from: '***', to: '*** (changed)' };
    await this.audit.record('User', id, 'update', actor.id, diff);
    // Deactivating, demoting or changing a password takes effect on the very next request: all of the user's tokens are revoked.
    if (dto.active === false || password || (dto.role && dto.role !== before.role)) await this.state.revokeAll(id);
    else this.state.invalidate(id);
    return after;
  }

  /**
   * Admin-initiated password reset: sets a one-time temporary password (returned once, here), makes the user choose their
   * own at next sign-in, and signs them out everywhere.
   */
  @Post(':id/password-reset')
  @HttpCode(200)
  @MinRole('ADMIN')
  async resetPassword(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    const u = await this.prisma.user.findUnique({ where: { id }, select: { id: true, email: true } });
    if (!u) throw new NotFoundException();
    const temporaryPassword = generatePassword();
    await this.prisma.user.update({
      where: { id },
      data: { passwordHash: await bcrypt.hash(temporaryPassword, bcryptCost()), mustChangePassword: true, passwordChangedAt: new Date(), loginFailures: 0, loginLockedUntil: null },
    });
    await this.state.revokeAll(id);
    await this.audit.record('User', id, 'password_reset', actor.id);
    return { temporaryPassword, mustChangePassword: true };
  }

  /** Clears a user's MFA (lost device and recovery codes) and signs them out everywhere. */
  @Post(':id/mfa/reset')
  @HttpCode(204)
  @MinRole('ADMIN')
  async resetMfa(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    await this.mfa.adminReset(id, actor.id);
  }
}

@Module({ imports: [AuthModule], controllers: [UsersController] })
export class UsersModule {}
