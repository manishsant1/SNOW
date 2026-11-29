import { BadRequestException, Body, Controller, Delete, Get, Module, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TaskKind } from '@prisma/client';
import { IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { TasksModule } from '../tasks/tasks.module';
import { OPS } from './rules.evaluate';
import { ACTION_TYPES, RECIPIENTS, RulesEngine, SETTABLE_FIELDS, TRIGGERS, validateRuleDefinition } from './rules.engine';

class CreateRuleDto {
  @IsString() @Length(1, 120) name: string;
  @IsOptional() @IsString() description?: string;
  @IsIn(TRIGGERS as unknown as string[]) triggerEvent: string;
  @IsOptional() @IsEnum(TaskKind) kind?: TaskKind | null;
  @IsObject() conditions: Record<string, unknown>;
  @IsArray() actions: unknown[];
  @IsOptional() @IsInt() order?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
class UpdateRuleDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsIn(TRIGGERS as unknown as string[]) triggerEvent?: string;
  @IsOptional() @IsEnum(TaskKind) kind?: TaskKind | null;
  @IsOptional() @IsObject() conditions?: Record<string, unknown>;
  @IsOptional() @IsArray() actions?: unknown[];
  @IsOptional() @IsInt() order?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
class TestDto { @IsUUID() taskId: string }

@ApiTags('rules')
@ApiBearerAuth()
@Controller('rules')
export class RulesController {
  constructor(private prisma: PrismaService, private audit: AuditService, private engine: RulesEngine) {}

  /** Vocabulary for the rule builder UI. */
  @Get('meta')
  @MinRole('MANAGER')
  async meta() {
    const [templates, groups] = await Promise.all([
      this.prisma.notificationTemplate.findMany({ select: { key: true }, distinct: ['key'], orderBy: { key: 'asc' } }),
      this.prisma.group.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return {
      triggers: TRIGGERS, operators: OPS, actionTypes: ACTION_TYPES, settableFields: SETTABLE_FIELDS, recipients: RECIPIENTS,
      templates: templates.map((t) => t.key), groups,
      fields: ['priority', 'impact', 'urgency', 'category', 'state', 'shortDescription', 'description', 'assignedToId', 'assignmentGroupId', 'assignmentGroup.name', 'caller.email', 'event.from', 'event.to', 'event.commentKind', 'event.byCaller', 'sla.type', 'sla.name'],
    };
  }

  @Get()
  @MinRole('MANAGER')
  list() {
    return this.prisma.rule.findMany({ orderBy: [{ triggerEvent: 'asc' }, { order: 'asc' }, { name: 'asc' }], include: { _count: { select: { executions: true } } } });
  }

  @Get(':id/executions')
  @MinRole('MANAGER')
  executions(@Param('id') id: string) {
    return this.prisma.ruleExecution.findMany({ where: { ruleId: id }, orderBy: { at: 'desc' }, take: 25 });
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Body() dto: CreateRuleDto, @CurrentUser() actor: AuthUser) {
    validateRuleDefinition(dto.conditions, dto.actions);
    const rule = await this.prisma.rule.create({ data: { ...dto, kind: dto.kind ?? null, conditions: dto.conditions as any, actions: dto.actions as any } });
    await this.audit.record('Rule', rule.id, 'create', actor.id, diffObjects(null, rule as any));
    return rule;
  }

  @Patch(':id')
  @MinRole('ADMIN')
  async update(@Param('id') id: string, @Body() dto: UpdateRuleDto, @CurrentUser() actor: AuthUser) {
    const before = await this.prisma.rule.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    validateRuleDefinition(dto.conditions ?? before.conditions, dto.actions ?? before.actions);
    const after = await this.prisma.rule.update({ where: { id }, data: { ...dto, conditions: dto.conditions as any, actions: dto.actions as any } });
    await this.audit.record('Rule', id, 'update', actor.id, diffObjects(before as any, after as any));
    return after;
  }

  @Delete(':id')
  @MinRole('ADMIN')
  async remove(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    const before = await this.prisma.rule.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    await this.prisma.rule.delete({ where: { id } });
    await this.audit.record('Rule', id, 'delete', actor.id, diffObjects(before as any, null));
    return { ok: true };
  }

  @Post(':id/test')
  @MinRole('MANAGER')
  async test(@Param('id') id: string, @Body() dto: TestDto) {
    const rule = await this.prisma.rule.findUnique({ where: { id } });
    if (!rule) throw new NotFoundException();
    return { matched: await this.engine.test(rule.conditions as any, dto.taskId) };
  }
}

@Module({ imports: [TasksModule, NotificationsModule], controllers: [RulesController], providers: [RulesEngine] })
export class RulesModule {}
