import { Injectable, Module } from '@nestjs/common';
import { DomainEvent, EventBus } from '../events/event-bus';
import { NotificationsModule, NotificationsService } from '../notifications/notifications.module';
import { PrismaService } from '../prisma/prisma.service';
import { TasksModule } from '../tasks/tasks.module';
import { ApprovalsController, CatalogController, CatalogTasksController, RequestsController } from './catalog.controllers';
import { CatalogService, labelled } from './catalog.service';
import { FormField } from './form';

/** Turns catalog domain events into notifications (templates are editable by admins). */
@Injectable()
export class CatalogNotifier {
  constructor(private prisma: PrismaService, private notifs: NotificationsService, bus: EventBus) {
    bus.on('approval.requested', (e) => this.approvalRequested(e));
    bus.on('approval.decided', (e) => this.approvalDecided(e));
    bus.on('ritm.state_changed', (e) => this.stateChanged(e));
    bus.on('catalog_task.opened', (e) => this.taskOpened(e));
  }

  private origin = () => process.env.WEB_ORIGIN ?? '';

  private async ctxFor(ritmId: string) {
    const ritm = await this.prisma.task.findUnique({
      where: { id: ritmId },
      include: { caller: { select: { id: true, name: true, email: true } }, parent: true, requestItem: { include: { catalogItem: { select: { name: true, formSchema: true } } } } },
    });
    if (!ritm?.parent || !ritm.requestItem) return null;
    const req = ritm.parent;
    return {
      req, ritm, requester: ritm.caller,
      ctx: {
        task: { id: req.id, number: req.number, shortDescription: req.shortDescription, state: ritm.state },
        item: { name: ritm.requestItem.catalogItem.name, number: ritm.number },
        requester: ritm.caller,
        details: labelled(ritm.requestItem.catalogItem.formSchema as unknown as FormField[], ritm.requestItem.variables as Record<string, unknown>).map((d) => `${d.label}: ${d.value}`).join('\n'),
        link: { portal: `${this.origin()}/portal/requests/${req.number}`, approvals: `${this.origin()}/portal/approvals`, workspace: `${this.origin()}/workspace/requests/${req.number}` },
      } as Record<string, any>,
    };
  }

  private async approvalRequested(e: DomainEvent) {
    const a = await this.prisma.approval.findUnique({ where: { id: e.payload.approvalId } });
    if (!a || a.state !== 'requested') return;
    const c = await this.ctxFor(a.taskId);
    if (!c) return;
    let ids: string[] = a.approverId ? [a.approverId] : [];
    if (a.approverGroupId) ids = (await this.prisma.groupMember.findMany({ where: { groupId: a.approverGroupId, user: { active: true } } })).map((m) => m.userId);
    ids = ids.filter((id) => id !== c.requester.id);
    await this.notifs.send(ids, 'approval.requested', { ...c.ctx, approval: { stepName: a.stepName } }, { id: c.req.id, number: c.req.number });
  }

  private async approvalDecided(e: DomainEvent) {
    if (e.payload.decision !== 'rejected') return;
    const a = await this.prisma.approval.findUnique({ where: { id: e.payload.approvalId }, include: { decidedBy: { select: { name: true } } } });
    const c = a && (await this.ctxFor(a.taskId));
    if (!a || !c) return;
    await this.notifs.send([c.requester.id], 'request.rejected', { ...c.ctx, approval: { stepName: a.stepName, comments: a.comments, decidedBy: a.decidedBy } }, { id: c.req.id, number: c.req.number });
  }

  private async stateChanged(e: DomainEvent) {
    const { to, from } = e.payload;
    const key = to === 'Fulfilled' ? 'request.fulfilled' : to === 'Closed Incomplete' ? 'request.incomplete' : to === 'In Progress' && from === 'Pending Approval' ? 'request.approved' : null;
    if (!key) return;
    const c = await this.ctxFor(e.payload.taskId);
    if (c) await this.notifs.send([c.requester.id], key, c.ctx, { id: c.req.id, number: c.req.number });
  }

  private async taskOpened(e: DomainEvent) {
    const t = await this.prisma.task.findUnique({ where: { id: e.payload.taskId } });
    if (!t?.parentId) return;
    const c = await this.ctxFor(t.parentId);
    if (!c) return;
    const ids = t.assignedToId ? [t.assignedToId]
      : t.assignmentGroupId ? (await this.prisma.groupMember.findMany({ where: { groupId: t.assignmentGroupId, user: { active: true, role: { in: ['AGENT', 'MANAGER', 'ADMIN'] } } } })).map((m) => m.userId) : [];
    await this.notifs.send(ids, 'catalog_task.assigned', { ...c.ctx, ctask: { number: t.number, shortDescription: t.shortDescription, description: t.description }, link: { ...c.ctx.link, task: `${this.origin()}/workspace/tasks/${t.number}` } }, { id: t.id, number: t.number });
  }
}

@Module({
  imports: [TasksModule, NotificationsModule],
  controllers: [CatalogController, RequestsController, ApprovalsController, CatalogTasksController],
  providers: [CatalogService, CatalogNotifier],
  exports: [CatalogService],
})
export class CatalogModule {}
