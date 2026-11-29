import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { BulkUpdateDto, CommentDto, CreateIncidentDto, IncidentListQuery, UpdateIncidentDto } from './incident.dto';
import { CATEGORIES, CONTACT_TYPES, INCIDENT_STATES, RESOLUTION_CODES } from './tasks.constants';
import { TasksService } from './tasks.service';

@ApiTags('incidents')
@ApiBearerAuth()
@Controller('incidents')
export class IncidentsController {
  constructor(private tasks: TasksService) {}

  @Get('meta')
  async meta() {
    return {
      states: INCIDENT_STATES,
      categories: CATEGORIES,
      resolutionCodes: RESOLUTION_CODES,
      contactTypes: CONTACT_TYPES,
      ...(await this.tasks.meta('INCIDENT')),
    };
  }

  @Get()
  list(@Query() q: IncidentListQuery, @CurrentUser() u: AuthUser) {
    return this.tasks.list('INCIDENT', q, u);
  }

  @Post()
  create(@Body() dto: CreateIncidentDto, @CurrentUser() u: AuthUser) {
    return this.tasks.create('INCIDENT', dto, u);
  }

  @Post('bulk')
  @MinRole('AGENT')
  bulk(@Body() dto: BulkUpdateDto, @CurrentUser() u: AuthUser) {
    return this.tasks.bulkUpdate('INCIDENT', dto.ids, dto.patch as UpdateIncidentDto, u);
  }

  @Get(':id')
  get(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.tasks.get('INCIDENT', id, u);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateIncidentDto, @CurrentUser() u: AuthUser) {
    return this.tasks.update('INCIDENT', id, dto, u);
  }

  @Get(':id/activity')
  activity(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    return this.tasks.activity('INCIDENT', id, u);
  }

  @Post(':id/comments')
  comment(@Param('id') id: string, @Body() dto: CommentDto, @CurrentUser() u: AuthUser) {
    return this.tasks.addComment('INCIDENT', id, dto.kind, dto.body, u);
  }
}
