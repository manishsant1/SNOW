import { Controller, Get, Module, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MinRole } from '../common/auth.decorators';
import { AuditService } from './audit.service';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit')
export class AuditController {
  constructor(private audit: AuditService) {}

  @Get(':entity/:id')
  @MinRole('AGENT')
  history(@Param('entity') entity: string, @Param('id') id: string) {
    return this.audit.forEntity(entity, id);
  }
}

@Module({ controllers: [AuditController] })
export class AuditApiModule {}
