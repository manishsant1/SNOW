import { Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, IsUUID, MinLength } from 'class-validator';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, CurrentUser, hasRole, MinRole } from '../common/auth.decorators';
import { paged, PageQuery, skipTake } from '../common/pagination';
import { AuthModule } from '../auth/auth.module';
import { UserStateService } from '../auth/user-state.service';
import { PrismaService } from '../prisma/prisma.service';

class GroupDto {
  @IsString() @MinLength(1) name: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsUUID() managerId?: string;
}
class UpdateGroupDto {
  @IsOptional() @IsString() @MinLength(1) name?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsUUID() managerId?: string;
}
class MemberDto {
  @IsUUID() userId: string;
}

@ApiTags('groups')
@ApiBearerAuth()
@Controller('groups')
export class GroupsController {
  constructor(private prisma: PrismaService, private audit: AuditService, private state: UserStateService) {}

  /** Agents see only groups they belong to; managers/admins see all (needed for assignment). */
  @Get()
  @MinRole('AGENT')
  async list(@Query() q: PageQuery, @CurrentUser() u: AuthUser) {
    const where = {
      ...(hasRole(u, 'MANAGER') ? {} : { id: { in: u.groupIds } }),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' as const } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.group.findMany({
        where,
        orderBy: { name: 'asc' },
        include: { _count: { select: { members: true } } },
        ...skipTake(q),
      }),
      this.prisma.group.count({ where }),
    ]);
    return paged(items, total, q);
  }

  @Get(':id')
  @MinRole('AGENT')
  async get(@Param('id') id: string) {
    const g = await this.prisma.group.findUnique({
      where: { id },
      include: { members: { include: { user: { select: { id: true, name: true, email: true, role: true } } } } },
    });
    if (!g) throw new NotFoundException();
    return g;
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Body() dto: GroupDto, @CurrentUser() actor: AuthUser) {
    const g = await this.prisma.group.create({ data: dto });
    await this.audit.record('Group', g.id, 'create', actor.id, diffObjects(null, g));
    return g;
  }

  @Patch(':id')
  @MinRole('ADMIN')
  async update(@Param('id') id: string, @Body() dto: UpdateGroupDto, @CurrentUser() actor: AuthUser) {
    const before = await this.prisma.group.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    const after = await this.prisma.group.update({ where: { id }, data: dto });
    await this.audit.record('Group', id, 'update', actor.id, diffObjects(before, after));
    return after;
  }

  @Post(':id/members')
  @MinRole('ADMIN')
  async addMember(@Param('id') id: string, @Body() dto: MemberDto, @CurrentUser() actor: AuthUser) {
    await this.prisma.groupMember.upsert({
      where: { groupId_userId: { groupId: id, userId: dto.userId } },
      create: { groupId: id, userId: dto.userId },
      update: {},
    });
    this.state.invalidate(dto.userId); // group queues change on the user's next request, not after the token expires
    await this.audit.record('Group', id, 'member_added', actor.id, { userId: dto.userId });
    return { ok: true };
  }

  @Delete(':id/members/:userId')
  @MinRole('ADMIN')
  async removeMember(@Param('id') id: string, @Param('userId') userId: string, @CurrentUser() actor: AuthUser) {
    await this.prisma.groupMember.deleteMany({ where: { groupId: id, userId } });
    this.state.invalidate(userId);
    await this.audit.record('Group', id, 'member_removed', actor.id, { userId });
    return { ok: true };
  }
}

@Module({ imports: [AuthModule], controllers: [GroupsController] })
export class GroupsModule {}
