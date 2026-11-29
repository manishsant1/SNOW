import { Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';
import { AuthUser, CurrentUser, hasRole, MinRole } from '../common/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';

class ViewQuery {
  @IsOptional() @IsString() entity?: string;
}

class ViewDto {
  @IsString() @Length(1, 80) name: string;
  @IsString() entity: string;
  @IsIn(['personal', 'global']) scope: 'personal' | 'global';
  @IsObject() filters: Record<string, unknown>;
  @IsOptional() @IsArray() @IsString({ each: true }) columns?: string[];
  @IsOptional() @IsString() sort?: string;
}

@ApiTags('views')
@ApiBearerAuth()
@Controller('views')
export class ViewsController {
  constructor(private prisma: PrismaService) {}

  @Get()
  @MinRole('AGENT')
  list(@Query() q: ViewQuery, @CurrentUser() u: AuthUser) {
    return this.prisma.savedView.findMany({
      where: { entity: q.entity ?? 'Incident', OR: [{ ownerId: u.id }, { scope: 'global' }] },
      orderBy: [{ scope: 'asc' }, { name: 'asc' }],
    });
  }

  @Post()
  @MinRole('AGENT')
  create(@Body() dto: ViewDto, @CurrentUser() u: AuthUser) {
    if (dto.scope === 'global' && !hasRole(u, 'MANAGER')) throw new ForbiddenException('Only managers can share views');
    return this.prisma.savedView.create({
      data: { ...dto, filters: dto.filters as any, columns: dto.columns ?? [], ownerId: u.id },
    });
  }

  @Delete(':id')
  @MinRole('AGENT')
  async remove(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const v = await this.prisma.savedView.findUnique({ where: { id } });
    if (!v) throw new NotFoundException();
    if (v.ownerId !== u.id && !hasRole(u, 'ADMIN')) throw new ForbiddenException();
    await this.prisma.savedView.delete({ where: { id } });
    return { ok: true };
  }
}
