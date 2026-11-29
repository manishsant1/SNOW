import { Controller, Get, Module } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { APP_GUARD } from '@nestjs/core';
import { AuditApiModule } from './audit/audit.controller';
import { AuditModule } from './audit/audit.service';
import { AuthModule } from './auth/auth.module';
import { Public } from './common/auth.decorators';
import { JwtAuthGuard, RolesGuard } from './common/guards';
import { GroupsModule } from './groups/groups.module';
import { PrismaModule } from './prisma/prisma.service';
import { UsersModule } from './users/users.module';
import { CatalogModule } from './catalog/catalog.module';
import { EventsModule } from './events/event-bus';
import { NotificationsModule } from './notifications/notifications.module';
import { RulesModule } from './rules/rules.module';
import { SlaModule } from './sla/sla.module';
import { TelemetryModule } from './telemetry/telemetry.module';
import { TasksModule } from './tasks/tasks.module';

/** Which build is running: the release package ships a BUILD_SHA file, so deploy checks can prove the new code is live. */
const version = (() => {
  try { return readFileSync(join(__dirname, '..', 'BUILD_SHA'), 'utf8').trim(); } catch { return process.env.BUILD_SHA ?? 'dev'; }
})();

@Controller('health')
class HealthController {
  @Public()
  @Get()
  health() {
    return { status: 'ok', version };
  }
}

@Module({
  imports: [EventsModule, PrismaModule, TasksModule, SlaModule, NotificationsModule, RulesModule, CatalogModule, TelemetryModule, AuditModule, AuthModule, UsersModule, GroupsModule, AuditApiModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
