import { Body, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { IsBoolean, IsEmail, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { paged, PageQuery, skipTake } from '../common/pagination';
import { AuthModule } from '../auth/auth.module';
import { MfaService } from '../auth/mfa.service';
import { PrismaService } from '../prisma/prisma.service';

class CreateUserDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) name: string;
  @IsString() @MinLength(8) password: string;
  @IsEnum(Role) role: Role;
  @IsOptional() @IsString() department?: string;
}

class UpdateUserDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsEnum(Role) role?: Role;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() department?: string;
  @IsOptional() @IsString() @MinLength(8) password?: string;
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
  constructor(private prisma: PrismaService, private audit: AuditService, private mfa: MfaService) {}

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

  @Post()
  @MinRole('ADMIN')
  async create(@Body() dto: CreateUserDto, @CurrentUser() actor: AuthUser) {
    const { password, ...rest } = dto;
    const u = await this.prisma.user.create({
      data: { ...rest, email: dto.email.toLowerCase(), passwordHash: await bcrypt.hash(password, 10) },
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
    const { password, ...rest } = dto;
    const after = await this.prisma.user.update({
      where: { id },
      data: { ...rest, ...(password ? { passwordHash: await bcrypt.hash(password, 10) } : {}) },
      select,
    });
    const diff: Record<string, unknown> = diffObjects(before, after);
    if (password) diff.password = { from: '***', to: '*** (changed)' };
    await this.audit.record('User', id, 'update', actor.id, diff);
    if (dto.active === false) {
      await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    return after;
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
