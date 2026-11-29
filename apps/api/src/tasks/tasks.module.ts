import { Module } from '@nestjs/common';
import { IncidentsController } from './incidents.controller';
import { TasksService } from './tasks.service';
import { ViewsController } from './views.controller';

@Module({ controllers: [IncidentsController, ViewsController], providers: [TasksService], exports: [TasksService] })
export class TasksModule {}
