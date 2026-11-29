import { Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { EventBus } from '../events/event-bus';
import { PrismaService } from '../prisma/prisma.service';
import { counter, meter, shutdownTelemetry, telemetryEnabled } from './telemetry';

// Business metrics. All labels are low-cardinality enums (kind, priority, state, channel, status).
const tasksCreated = counter('itsm.tasks.created', 'Records created');
const stateChanges = counter('itsm.tasks.state_changes', 'Workflow state changes');
const comments = counter('itsm.tasks.comments', 'Comments and work notes added');
const slaWarnings = counter('itsm.sla.warnings', 'SLA warnings raised');
const slaBreaches = counter('itsm.sla.breaches', 'SLA breaches raised');
const approvals = counter('itsm.approvals.decided', 'Approval decisions');
const requestOutcomes = counter('itsm.requests.outcomes', 'Service requests reaching a final state');

/**
 * Turns domain events into metrics, and exposes backlog gauges (queried from the database at export
 * time, i.e. every ~30s). Only active when telemetry is enabled; otherwise it does nothing.
 */
@Injectable()
export class MetricsService implements OnApplicationShutdown {
  constructor(private prisma: PrismaService, bus: EventBus) {
    if (!telemetryEnabled) return;

    bus.on('task.created', async (e) => {
      const t = await this.prisma.task.findUnique({ where: { id: e.payload.taskId }, select: { kind: true, priority: true } });
      if (t) tasksCreated.add(1, { kind: t.kind, priority: String(t.priority) });
    });
    bus.on('task.state_changed', async (e) => { stateChanges.add(1, { kind: e.payload.kind, to: e.payload.to }); });
    bus.on('task.commented', async (e) => { comments.add(1, { kind: e.payload.kind, type: e.payload.commentKind }); });
    bus.on('sla.warning', async (e) => { slaWarnings.add(1, { type: e.payload.slaType }); });
    bus.on('sla.breached', async (e) => { slaBreaches.add(1, { type: e.payload.slaType }); });
    bus.on('approval.decided', async (e) => { approvals.add(1, { decision: e.payload.decision }); });
    bus.on('ritm.state_changed', async (e) => {
      if (['Fulfilled', 'Rejected', 'Closed Incomplete', 'Cancelled'].includes(e.payload.to)) requestOutcomes.add(1, { outcome: e.payload.to });
    });

    // ── backlog gauges ──
    meter.createObservableGauge('itsm.incidents.open', { description: 'Open incidents by priority' }).addCallback(async (r) => {
      const rows = await this.prisma.task.groupBy({ by: ['priority'], where: { kind: 'INCIDENT', state: { notIn: ['Resolved', 'Closed', 'Cancelled'] } }, _count: true });
      for (const x of rows) r.observe(x._count, { priority: String(x.priority) });
    });
    meter.createObservableGauge('itsm.incidents.by_state', { description: 'Incidents by workflow state' }).addCallback(async (r) => {
      const rows = await this.prisma.task.groupBy({ by: ['state'], where: { kind: 'INCIDENT' }, _count: true });
      for (const x of rows) r.observe(x._count, { state: x.state });
    });
    meter.createObservableGauge('itsm.sla.timers', { description: 'SLA timers by state' }).addCallback(async (r) => {
      const rows = await this.prisma.taskSla.groupBy({ by: ['state'], _count: true });
      for (const x of rows) r.observe(x._count, { state: x.state });
    });
    meter.createObservableGauge('itsm.approvals.pending', { description: 'Approvals waiting for a decision' }).addCallback(async (r) => {
      r.observe(await this.prisma.approval.count({ where: { state: 'requested' } }));
    });
    meter.createObservableGauge('itsm.outbox.pending', { description: 'Domain events not yet processed' }).addCallback(async (r) => {
      r.observe(await this.prisma.outboxEvent.count({ where: { processedAt: null, attempts: { lt: 5 } } }));
    });
    meter.createObservableGauge('itsm.outbox.oldest_age', { unit: 's', description: 'Age of the oldest unprocessed event (lag)' }).addCallback(async (r) => {
      const o = await this.prisma.outboxEvent.findFirst({ where: { processedAt: null, attempts: { lt: 5 } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } });
      r.observe(o ? (Date.now() - +o.createdAt) / 1000 : 0);
    });
  }

  /** Nest calls this on SIGTERM (Azure restarts/stops); flush the last batch of metrics first. */
  async onApplicationShutdown() {
    await shutdownTelemetry();
  }
}

@Module({ providers: [MetricsService] })
export class TelemetryModule {}
