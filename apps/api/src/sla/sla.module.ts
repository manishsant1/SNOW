import { Body, Controller, Get, Module, NotFoundException, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { SlaService } from './sla.service';

class UpdateSlaDefDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsInt() @Min(1) @Max(60 * 24 * 365) targetMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) warnPct?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

@ApiTags('sla')
@ApiBearerAuth()
@Controller('sla')
export class SlaController {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  @Get('definitions')
  @MinRole('AGENT')
  definitions() {
    return this.prisma.slaDefinition.findMany({ include: { schedule: true }, orderBy: [{ type: 'asc' }, { targetMinutes: 'asc' }] });
  }

  @Get('schedules')
  @MinRole('AGENT')
  schedules() {
    return this.prisma.schedule.findMany();
  }

  @Patch('definitions/:id')
  @MinRole('ADMIN')
  async update(@Param('id') id: string, @Body() dto: UpdateSlaDefDto, @CurrentUser() actor: AuthUser) {
    const before = await this.prisma.slaDefinition.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    const after = await this.prisma.slaDefinition.update({ where: { id }, data: dto });
    await this.audit.record('SlaDefinition', id, 'update', actor.id, diffObjects(before as any, after as any));
    return after;
  }
}

@Module({ controllers: [SlaController], providers: [SlaService], exports: [SlaService] })
export class SlaModule {}
