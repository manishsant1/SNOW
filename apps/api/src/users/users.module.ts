import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Module, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthModule } from '../auth/auth.module';
import { bcryptCost } from '../auth/auth.service';
import { MfaService } from '../auth/mfa.service';
import { checkPassword, generatePassword } from '../auth/password';
import { UserStateService } from '../auth/user-state.service';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { paged, PageQuery, skipTake } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.service';

const RESERVED_EMAILS = ['system@itsm.local'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class CreateUserDto {
  @IsEmail() email: string;
  @IsString() @Length(1, 120) name: string;
  @IsEnum(Role) role: Role;
  @IsOptional() @IsString() @Length(0, 120) department?: string;
  /**
   * Leave out to have a strong temporary password generated (returned once; the person must change it at first sign-in).
   * Supply one to choose it yourself (it must pass the password policy).
   */
  @IsOptional() @IsString() password?: string;
  @IsOptional() @IsBoolean() mustChangePassword?: boolean;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) groupIds?: string[];
}

class BulkCreateDto {
  /** Rows: { email, name, role?, department?, groupIds? }. Checked one by one so a bad row does not block the others. */
  @IsArray() @ArrayMaxSize(200) users: Record<string, unknown>[];
}

class GroupsDto {
  @IsArray() @IsUUID('all', { each: true }) groupIds: string[];
}

class UpdateUserDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() @Length(0, 120) department?: string;
  @IsOptional() @IsString() @Length(1, 200) password?: string;
}

class UserListQuery extends PageQuery {
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsString() groupId?: string;
}

const select = {
  id: true, email: true, name: true, role: true, active: true, department: true, createdAt: true, mfaEnabled: true, mustChangePassword: true,
  memberships: { select: { group: { select: { id: true, name: true } } } },
};
const shape = <T extends { memberships?: { group: { id: string; name: string } }[] }>(u: T) => {
  const { memberships, ...rest } = u;
  return { ...rest, groups: (memberships ?? []).map((m) => m.group) };
};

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
    return paged(items.map(shape), total, q);
  }

  @Get(':id')
  @MinRole('AGENT')
  async get(@Param('id') id: string) {
    const u = await this.prisma.user.findUnique({ where: { id }, select });
    if (!u) throw new NotFoundException();
    return shape(u);
  }

  private assertStrong(password: string, email: string, name: string) {
    const errors = checkPassword(password, { email, name });
    if (errors.length) throw new BadRequestException({ message: errors.join(' '), errors });
  }

  /** Creates one account. Returns the user, plus the generated temporary password when the caller did not choose one. */
  private async createOne(dto: Omit<CreateUserDto, 'groupIds'> & { groupIds?: string[] }, actor: AuthUser) {
    const email = dto.email.trim().toLowerCase();
    const name = dto.name.trim();
    if (RESERVED_EMAILS.includes(email)) throw new BadRequestException('That address is reserved.');
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) throw new ConflictException('A user with this email already exists.');

    const generated = !dto.password;
    const password = dto.password ?? generatePassword();
    if (!generated) this.assertStrong(password, email, name);
    const groupIds = [...new Set(dto.groupIds ?? [])];
    if (groupIds.length && (await this.prisma.group.count({ where: { id: { in: groupIds } } })) !== groupIds.length) throw new BadRequestException('Unknown group.');

    const u = await this.prisma.user.create({
      data: {
        email, name, role: dto.role, department: dto.department?.trim() || null,
        passwordHash: await bcrypt.hash(password, bcryptCost()), passwordChangedAt: new Date(),
        mustChangePassword: generated ? true : dto.mustChangePassword ?? false,
        ...(groupIds.length ? { memberships: { create: groupIds.map((groupId) => ({ groupId })) } } : {}),
      },
      select,
    });
    await this.audit.record('User', u.id, 'create', actor.id, { ...diffObjects(null, { email, name, role: dto.role, department: dto.department ?? null }), ...(groupIds.length ? { groups: { from: null, to: groupIds.length } } : {}) });
    return { user: shape(u), ...(generated ? { temporaryPassword: password } : {}) };
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Body() dto: CreateUserDto, @CurrentUser() actor: AuthUser) {
    const r = await this.createOne(dto, actor);
    return { ...r.user, ...(r.temporaryPassword ? { temporaryPassword: r.temporaryPassword } : {}) };
  }

  /** Add several people at once (a class, a team). Each row succeeds or fails on its own; temporary passwords are returned once. */
  @Post('bulk')
  @HttpCode(200)
  @MinRole('ADMIN')
  async bulk(@Body() dto: BulkCreateDto, @CurrentUser() actor: AuthUser) {
    const results: { row: number; email: string; ok: boolean; id?: string; temporaryPassword?: string; error?: string }[] = [];
    const seen = new Set<string>();
    for (const [i, raw] of dto.users.entries()) {
      const email = String(raw.email ?? '').trim().toLowerCase();
      const row = i + 1;
      try {
        if (!EMAIL.test(email)) throw new BadRequestException('Not a valid email address.');
        if (seen.has(email)) throw new ConflictException('Listed twice.');
        seen.add(email);
        const name = String(raw.name ?? '').trim();
        if (!name) throw new BadRequestException('A name is required.');
        const role = (raw.role ? String(raw.role).trim().toUpperCase().replace(/\s+/g, '_') : 'END_USER') as Role;
        if (!Object.values(Role).includes(role)) throw new BadRequestException(`Unknown role "${raw.role}". Use END_USER, AGENT, MANAGER or ADMIN.`);
        const r = await this.createOne({ email, name, role, department: raw.department ? String(raw.department) : undefined, groupIds: Array.isArray(raw.groupIds) ? (raw.groupIds as string[]) : undefined }, actor);
        results.push({ row, email, ok: true, id: r.user.id, temporaryPassword: r.temporaryPassword });
      } catch (e: any) {
        results.push({ row, email, ok: false, error: (typeof e.response?.message === 'string' ? e.response.message : e.message) ?? 'Failed' });
      }
    }
    return { created: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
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
    const diff: Record<string, unknown> = diffObjects(shape(before) as any, shape(after) as any);
    delete diff.groups;
    if (password) diff.password = { from: '***', to: '*** (changed)' };
    await this.audit.record('User', id, 'update', actor.id, diff);
    // Deactivating, demoting or changing a password takes effect on the very next request: all of the user's tokens are revoked.
    if (dto.active === false || password || (dto.role && dto.role !== before.role)) await this.state.revokeAll(id);
    else this.state.invalidate(id);
    return shape(after);
  }

  /** Replace a person's assignment groups (which queues they see). Applies on their next request. */
  @Put(':id/groups')
  @MinRole('ADMIN')
  async setGroups(@Param('id') id: string, @Body() dto: GroupsDto, @CurrentUser() actor: AuthUser) {
    const u = await this.prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!u) throw new NotFoundException();
    const groupIds = [...new Set(dto.groupIds)];
    if (groupIds.length && (await this.prisma.group.count({ where: { id: { in: groupIds } } })) !== groupIds.length) throw new BadRequestException('Unknown group.');
    const before = await this.prisma.groupMember.findMany({ where: { userId: id }, include: { group: { select: { name: true } } } });
    await this.prisma.$transaction([
      this.prisma.groupMember.deleteMany({ where: { userId: id } }),
      this.prisma.groupMember.createMany({ data: groupIds.map((groupId) => ({ groupId, userId: id })) }),
    ]);
    this.state.invalidate(id);
    const after = await this.prisma.group.findMany({ where: { id: { in: groupIds } }, select: { name: true } });
    await this.audit.record('User', id, 'groups_changed', actor.id, { groups: { from: before.map((m) => m.group.name).sort().join(', ') || null, to: after.map((g) => g.name).sort().join(', ') || null } });
    return shape((await this.prisma.user.findUniqueOrThrow({ where: { id }, select })));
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
