import { Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CommentKind } from '@prisma/client';
import { IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { PageQuery } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.service';
import { CommentDto } from '../tasks/incident.dto';
import { TasksService } from '../tasks/tasks.service';
import { CatalogService } from './catalog.service';

class ItemDto {
  @IsUUID() categoryId: string;
  @IsString() @Length(2, 120) name: string;
  @IsString() @Length(2, 300) shortDescription: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() icon?: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsArray() formSchema: unknown[];
  @IsObject() approvalPolicy: Record<string, unknown>;
  @IsObject() fulfillmentTemplate: Record<string, unknown>;
}
class ItemPatchDto {
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @Length(2, 300) shortDescription?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() icon?: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsArray() formSchema?: unknown[];
  @IsOptional() @IsObject() approvalPolicy?: Record<string, unknown>;
  @IsOptional() @IsObject() fulfillmentTemplate?: Record<string, unknown>;
}
class CategoryDto {
  @IsString() @Length(2, 80) name: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() icon?: string;
  @IsOptional() @IsInt() order?: number;
}
class SubmitDto {
  @IsUUID() itemId: string;
  @IsObject() variables: Record<string, unknown>;
  @IsOptional() @IsUUID() requestedForId?: string;
}
class DecisionDto {
  @IsIn(['approved', 'rejected']) decision: 'approved' | 'rejected';
  @IsOptional() @IsString() @Length(0, 2000) comments?: string;
}
class TaskUpdateDto {
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsUUID() assignedToId?: string | null;
  @IsOptional() @IsString() @Length(0, 5000) notes?: string;
  @IsOptional() @IsInt() version?: number;
}
class RequestQuery extends PageQuery {
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() mine?: string;
  @IsOptional() @IsString() open?: string;
}
class TaskQuery extends PageQuery {
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() assignedToId?: string;
  @IsOptional() @IsString() open?: string;
  @IsOptional() @IsString() groupId?: string;
}
class ApprovalQuery {
  @IsOptional() @IsIn(['requested', 'approved', 'rejected', 'all']) state?: string;
}

@ApiTags('catalog')
@ApiBearerAuth()
@Controller('catalog')
export class CatalogController {
  constructor(private svc: CatalogService, private prisma: PrismaService) {}

  @Get() browse() { return this.svc.browse(); }
  @Get('items/:id') item(@Param('id') id: string) { return this.svc.getItem(id); }

  @Get('admin/items') @MinRole('ADMIN') adminItems() { return this.svc.adminItems(); }
  @Get('admin/items/:id') @MinRole('ADMIN') async adminItem(@Param('id') id: string) {
    const i = await this.prisma.catalogItem.findUnique({ where: { id } });
    if (!i) throw new NotFoundException();
    return i;
  }
  @Get('categories') @MinRole('ADMIN') categories() { return this.prisma.catalogCategory.findMany({ orderBy: [{ order: 'asc' }, { name: 'asc' }], include: { _count: { select: { items: true } } } }); }
  @Post('categories') @MinRole('ADMIN') createCategory(@Body() dto: CategoryDto) { return this.prisma.catalogCategory.create({ data: dto }); }
  @Patch('categories/:id') @MinRole('ADMIN') updateCategory(@Param('id') id: string, @Body() dto: CategoryDto) { return this.prisma.catalogCategory.update({ where: { id }, data: dto }); }

  @Post('items') @MinRole('ADMIN') create(@Body() dto: ItemDto, @CurrentUser() u: AuthUser) { return this.svc.createItem(dto, u); }
  @Patch('items/:id') @MinRole('ADMIN') update(@Param('id') id: string, @Body() dto: ItemPatchDto, @CurrentUser() u: AuthUser) { return this.svc.updateItem(id, dto, u); }
  @Delete('items/:id') @MinRole('ADMIN') remove(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.deleteItem(id, u); }
}

@ApiTags('requests')
@ApiBearerAuth()
@Controller('requests')
export class RequestsController {
  constructor(private svc: CatalogService, private tasks: TasksService) {}

  @Get() list(@Query() q: RequestQuery, @CurrentUser() u: AuthUser) { return this.svc.list(q, u); }
  @Post() submit(@Body() dto: SubmitDto, @CurrentUser() u: AuthUser) { return this.svc.submit(dto.itemId, dto.variables, dto.requestedForId, u); }
  @Get(':id') get(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.getRequest(id, u); }
  @Post(':id/cancel') cancel(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.cancel(id, u); }
  @Get(':id/activity') activity(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.activity(id, u); }
  @Post(':id/comments') async comment(@Param('id') id: string, @Body() dto: CommentDto, @CurrentUser() u: AuthUser) {
    const r = await this.svc.getRequest(id, u);
    return this.tasks.addComment('REQUEST', r.id, dto.kind as CommentKind, dto.body, u);
  }
}

@ApiTags('approvals')
@ApiBearerAuth()
@Controller('approvals')
export class ApprovalsController {
  constructor(private svc: CatalogService) {}

  @Get() mine(@Query() q: ApprovalQuery, @CurrentUser() u: AuthUser) { return this.svc.myApprovals(u, q.state); }
  @Get('count') async count(@CurrentUser() u: AuthUser) { return { count: await this.svc.approvalCount(u) }; }
  @Post(':id/decide') decide(@Param('id') id: string, @Body() dto: DecisionDto, @CurrentUser() u: AuthUser) { return this.svc.decide(id, dto.decision, dto.comments, u); }
}

@ApiTags('catalog-tasks')
@ApiBearerAuth()
@Controller('catalog-tasks')
export class CatalogTasksController {
  constructor(private svc: CatalogService, private tasks: TasksService) {}

  @Get() @MinRole('AGENT') list(@Query() q: TaskQuery, @CurrentUser() u: AuthUser) { return this.svc.listTasks(q, u); }
  @Get(':id') @MinRole('AGENT') get(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.getTask(id, u); }
  @Patch(':id') @MinRole('AGENT') update(@Param('id') id: string, @Body() dto: TaskUpdateDto, @CurrentUser() u: AuthUser) { return this.svc.updateTask(id, dto, u); }
  @Get(':id/activity') @MinRole('AGENT') activity(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.tasks.activity('CATALOG_TASK', id, u); }
  @Post(':id/comments') @MinRole('AGENT') comment(@Param('id') id: string, @Body() dto: CommentDto, @CurrentUser() u: AuthUser) {
    return this.tasks.addComment('CATALOG_TASK', id, dto.kind as CommentKind, dto.body, u);
  }
}
