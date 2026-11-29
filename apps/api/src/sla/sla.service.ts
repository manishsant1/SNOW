import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { EventBus } from '../events/event-bus';
import { PrismaService } from '../prisma/prisma.service';
import {
  businessMsBetween, dueAction, matchesCondition, newRec, onTaskState, SlaCondition, SlaRec, withTimers,
} from './sla.calc';
import { recOf, specOf } from './sla.view';

const TICK_MS = 15_000;
const defInclude = { schedule: true } as const;

@Injectable()
export class SlaService implements OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger('SLA');
  private timer?: NodeJS.Timeout;

  constructor(private prisma: PrismaService, private bus: EventBus) {
    bus.on('task.created', (e) => this.attach(e.payload.taskId));
    bus.on('task.updated', async (e) => {
      const c = e.payload.changes ?? {};
      if ('priority' in c || 'category' in c) await this.reconcile(e.payload.taskId);
    });
    bus.on('task.state_changed', (e) => this.applyState(e.payload.taskId));
  }

  async onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error(e.message)), TICK_MS);
    this.timer.unref();
    // Attach SLAs to existing tickets that predate the SLA engine (idempotent).
    void this.backfill().catch((e) => this.log.error(`backfill: ${e.message}`));
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async backfill() {
    const defs = await this.prisma.slaDefinition.findMany({ where: { active: true }, select: { kind: true } });
    const kinds = [...new Set(defs.map((d) => d.kind))];
    const tasks = await this.prisma.task.findMany({ where: { kind: { in: kinds }, slas: { none: {} } }, select: { id: true }, take: 500 });
    for (const t of tasks) await this.attach(t.id);
    if (tasks.length) this.log.log(`Attached SLAs to ${tasks.length} existing tasks`);
  }

  /** Create timers for every active definition the task matches (idempotent per task+definition). */
  async attach(taskId: string, carry: Record<string, number> = {}) {
    const task = await this.prisma.task.findUnique({ where: { id: taskId } });
    if (!task) return;
    const defs = await this.prisma.slaDefinition.findMany({ where: { active: true, kind: task.kind }, include: defInclude });
    const existing = new Set((await this.prisma.taskSla.findMany({ where: { taskId }, select: { slaDefId: true } })).map((s) => s.slaDefId));
    const now = new Date();
    for (const def of defs) {
      if (existing.has(def.id) || !matchesCondition(def.condition as SlaCondition, task)) continue;
      const spec = specOf(def);
      let rec: SlaRec = newRec(task.openedAt);
      if (carry[def.type]) rec = { ...rec, elapsedMs: carry[def.type], lastResumedAt: now }; // continue the clock of a replaced timer
      // Replay current state (backfill of resolved/on-hold tickets).
      let replayAt = ['Resolved', 'Closed', 'Cancelled'].includes(task.state) ? (task.resolvedAt ?? task.closedAt ?? now) : now;
      // We cannot know when work really started on a ticket that predates the engine, so a response
      // timer for a ticket that has already left "New" is treated as met on arrival.
      if (def.type === 'RESPONSE' && task.state !== 'New') replayAt = task.openedAt;
      rec = withTimers(onTaskState(rec, task.state, replayAt, spec), now, spec);
      try {
        await this.prisma.taskSla.create({ data: { taskId, slaDefId: def.id, startedAt: task.openedAt, ...rec } });
      } catch (e: any) {
        if (e.code !== 'P2002') throw e; // already attached by a concurrent run
      }
    }
  }

  /** Priority or category changed: drop timers that no longer apply, add the ones that now do. */
  async reconcile(taskId: string) {
    const task = await this.prisma.task.findUnique({ where: { id: taskId }, include: { slas: { include: { slaDef: { include: defInclude } } } } });
    if (!task) return;
    const now = new Date();
    const carry: Record<string, number> = {};
    for (const s of task.slas) {
      if (!['RUNNING', 'PAUSED'].includes(s.state)) continue;
      if (s.slaDef.active && matchesCondition(s.slaDef.condition as SlaCondition, task)) continue;
      const spec = specOf(s.slaDef);
      const used = s.elapsedMs + (s.lastResumedAt ? businessMsBetween(s.lastResumedAt, now, spec.schedule) : 0);
      carry[s.slaDef.type] = Math.max(carry[s.slaDef.type] ?? 0, used);
      await this.prisma.taskSla.update({ where: { id: s.id }, data: { state: 'CANCELLED', elapsedMs: used, lastResumedAt: null, warnAt: null, breachAt: null, stoppedAt: now } });
    }
    await this.attach(taskId, carry);
  }

  /** Task changed state: pause / resume / stop its timers. */
  async applyState(taskId: string) {
    const task = await this.prisma.task.findUnique({ where: { id: taskId }, include: { slas: { include: { slaDef: { include: defInclude } } } } });
    if (!task) return;
    const now = new Date();
    for (const s of task.slas) {
      const spec = specOf(s.slaDef);
      const before = recOf(s);
      const after = onTaskState(before, task.state, now, spec);
      if (after === before || JSON.stringify(after) === JSON.stringify(before)) continue;
      await this.prisma.taskSla.update({
        where: { id: s.id },
        data: { state: after.state, elapsedMs: after.elapsedMs, lastResumedAt: after.lastResumedAt, warnAt: after.warnAt, breachAt: after.breachAt, breachedAt: after.breachedAt, stoppedAt: after.stoppedAt },
      });
    }
  }

  /**
   * Find timers whose warning or breach time has passed and raise events once each.
   * The conditional update makes this safe if two API instances tick simultaneously.
   */
  async tick(now = new Date()) {
    const due = await this.prisma.taskSla.findMany({
      where: { state: 'RUNNING', OR: [{ breachAt: { lte: now }, breachedAt: null }, { warnAt: { lte: now }, warnedAt: null }] },
      include: { slaDef: true },
      take: 200,
    });
    let raised = 0;
    for (const s of due) {
      const action = dueAction(recOf(s), now);
      if (action === 'breach') {
        const r = await this.prisma.taskSla.updateMany({ where: { id: s.id, breachedAt: null, state: 'RUNNING' }, data: { state: 'BREACHED', breachedAt: now, breachAt: null, warnAt: null } });
        if (r.count) { await this.emit('sla.breached', s); raised++; }
      } else if (action === 'warn') {
        const r = await this.prisma.taskSla.updateMany({ where: { id: s.id, warnedAt: null, state: 'RUNNING' }, data: { warnedAt: now, warnAt: null } });
        if (r.count) { await this.emit('sla.warning', s); raised++; }
      }
    }
    return raised;
  }

  private emit(type: string, s: { id: string; taskId: string; slaDef: { name: string; type: string; targetMinutes: number } }) {
    return this.bus.publish(type, {
      taskId: s.taskId, slaId: s.id, slaName: s.slaDef.name, slaType: s.slaDef.type, targetMinutes: s.slaDef.targetMinutes, depth: 0,
    });
  }
}
