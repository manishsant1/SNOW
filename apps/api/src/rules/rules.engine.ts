import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DomainEvent, EventBus } from '../events/event-bus';
import { NotificationsService } from '../notifications/notifications.module';
import { render } from '../notifications/render';
import { PrismaService } from '../prisma/prisma.service';
import { counter } from '../telemetry/telemetry';
import { TasksService } from '../tasks/tasks.service';
import { TERMINAL_STATES } from '../tasks/tasks.constants';
import { Condition, evaluate, validateCondition } from './rules.evaluate';

const ruleRuns = counter('itsm.rules.executions', 'Automation rule executions');
export const TRIGGERS = ['task.created', 'task.updated', 'task.state_changed', 'task.commented', 'sla.warning', 'sla.breached'] as const;
export const SETTABLE_FIELDS = ['category', 'impact', 'urgency', 'priority', 'assignmentGroupId', 'assignedToId'] as const;
export const ACTION_TYPES = ['set_field', 'assign_group', 'assign_user', 'assign_least_loaded', 'notify', 'add_work_note', 'escalate'] as const;
export const RECIPIENTS = ['caller', 'assignee', 'opened_by', 'group_manager', 'group_members', 'assignee_or_group', 'managers', 'admins'];
const MAX_DEPTH = 3;
const PRIORITY_LABEL: Record<number, string> = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Planning' };

export interface RuleAction { type: (typeof ACTION_TYPES)[number]; [param: string]: any }

/** Throws BadRequestException describing the first problem in an action list. */
export function validateActions(actions: unknown): asserts actions is RuleAction[] {
  if (!Array.isArray(actions)) throw new BadRequestException('actions must be an array');
  actions.forEach((a: any, i) => {
    const at = `actions[${i}]`;
    if (!a || !ACTION_TYPES.includes(a.type)) throw new BadRequestException(`${at}: unknown action type "${a?.type}"`);
    if (a.type === 'set_field' && (!SETTABLE_FIELDS.includes(a.field) || a.value === undefined)) throw new BadRequestException(`${at}: set_field needs field (${SETTABLE_FIELDS.join(', ')}) and value`);
    if (a.type === 'assign_group' && !a.group) throw new BadRequestException(`${at}: assign_group needs "group"`);
    if (a.type === 'assign_user' && !a.user) throw new BadRequestException(`${at}: assign_user needs "user"`);
    if (a.type === 'notify' && (!a.template || !Array.isArray(a.to) || !a.to.length)) throw new BadRequestException(`${at}: notify needs "template" and a non-empty "to" list`);
    if (a.type === 'add_work_note' && !a.body) throw new BadRequestException(`${at}: add_work_note needs "body"`);
  });
}
export function validateRuleDefinition(conditions: unknown, actions: unknown) {
  try { validateCondition(conditions); } catch (e: any) { throw new BadRequestException(e.message); }
  validateActions(actions);
}

@Injectable()
export class RulesEngine {
  private log = new Logger('Rules');

  constructor(private prisma: PrismaService, private bus: EventBus, private tasks: TasksService, private notifs: NotificationsService) {
    for (const t of TRIGGERS) bus.on(t, (e) => this.handle(e));
  }

  private async loadTask(id: string) {
    return this.prisma.task.findUnique({
      where: { id },
      include: {
        caller: { select: { id: true, name: true, email: true } },
        assignedTo: { select: { id: true, name: true, email: true } },
        assignmentGroup: { select: { id: true, name: true, managerId: true } },
        incident: true,
      },
    });
  }

  private async buildContext(e: DomainEvent, task: NonNullable<Awaited<ReturnType<RulesEngine['loadTask']>>>) {
    const p = e.payload;
    const { incident, ...t } = task;
    const comment = p.commentId ? await this.prisma.taskComment.findUnique({ where: { id: p.commentId } }) : null;
    const actor = p.actorId ? await this.prisma.user.findUnique({ where: { id: p.actorId }, select: { id: true, name: true, email: true } }) : null;
    const extra = { ...(incident ? { resolutionCode: incident.resolutionCode, resolutionNotes: incident.resolutionNotes } : {}), priorityLabel: PRIORITY_LABEL[task.priority] };
    return {
      ...t,
      ...extra,
      task: { ...t, ...extra }, // namespace used by notification templates: {{task.number}}
      event: { id: e.id, type: e.type, from: p.from, to: p.to, commentKind: p.commentKind, byCaller: p.byCaller, authorId: p.authorId },
      changes: p.changes ?? null,
      comment: comment ? { body: comment.body, kind: comment.kind } : null,
      actor,
      sla: p.slaId ? { name: p.slaName, type: p.slaType, targetMinutes: p.targetMinutes } : null,
      group: task.assignmentGroup,
      assignee: task.assignedTo,
      link: { portal: `${process.env.WEB_ORIGIN ?? ''}/portal/tickets/${task.number}`, workspace: `${process.env.WEB_ORIGIN ?? ''}/workspace/incidents/${task.number}` },
    };
  }

  async handle(e: DomainEvent) {
    const depth: number = e.payload.depth ?? 0;
    if (depth >= MAX_DEPTH) { this.log.warn(`Skipping ${e.type} ${e.id}: automation depth ${depth} reached`); return; }
    let task = await this.loadTask(e.payload.taskId);
    if (!task) return;

    const rules = await this.prisma.rule.findMany({
      where: { triggerEvent: e.type, active: true, OR: [{ kind: null }, { kind: task.kind }] },
      orderBy: [{ order: 'asc' }, { name: 'asc' }],
    });
    for (const rule of rules) {
      const ctx = await this.buildContext(e, task);
      let matched = false;
      try { matched = evaluate(rule.conditions as Condition, ctx); } catch (err: any) { this.log.error(`Rule "${rule.name}" condition error: ${err.message}`); }
      if (!matched) continue;

      // Idempotency: a given rule runs at most once per event, even if the event is redelivered.
      try {
        await this.prisma.ruleExecution.create({ data: { ruleId: rule.id, eventId: e.id, taskId: task.id, status: 'running' } });
      } catch (err: any) {
        if (err.code === 'P2002') continue;
        throw err;
      }
      let status = 'ok';
      let detail: string | undefined;
      try {
        const done: string[] = [];
        for (const action of rule.actions as unknown as RuleAction[]) {
          done.push(await this.run(action, ctx, rule.name, depth));
          const fresh = await this.loadTask(task.id);
          if (fresh) Object.assign(ctx, await this.buildContext(e, fresh));
        }
        detail = done.filter(Boolean).join('; ');
      } catch (err: any) {
        status = 'error';
        detail = String(err.message).slice(0, 500);
        this.log.error(`Rule "${rule.name}" failed on ${task.number}: ${detail}`);
      }
      ruleRuns.add(1, { trigger: e.type, status });
      await this.prisma.ruleExecution.updateMany({ where: { ruleId: rule.id, eventId: e.id }, data: { status, detail } });
      task = (await this.loadTask(task.id)) ?? task;
    }
  }

  // ───────── actions ─────────
  private async groupId(ref: string) {
    const g = await this.prisma.group.findFirst({ where: { OR: [{ id: /^[0-9a-f-]{36}$/i.test(ref) ? ref : undefined }, { name: ref }] } });
    if (!g) throw new Error(`Unknown group "${ref}"`);
    return g.id;
  }
  private async userId(ref: string) {
    const u = await this.prisma.user.findFirst({ where: { OR: [{ id: /^[0-9a-f-]{36}$/i.test(ref) ? ref : undefined }, { email: ref.toLowerCase() }] } });
    if (!u) throw new Error(`Unknown user "${ref}"`);
    return u.id;
  }

  private async run(a: RuleAction, ctx: any, ruleName: string, depth: number): Promise<string> {
    const src = ruleName;
    switch (a.type) {
      case 'set_field': {
        const v = ['assignmentGroupId'].includes(a.field) ? await this.groupId(String(a.value)) : a.field === 'assignedToId' ? (a.value ? await this.userId(String(a.value)) : null) : a.value;
        await this.tasks.systemUpdate(ctx.id, { [a.field]: v }, src, depth);
        return `set ${a.field}`;
      }
      case 'assign_group':
        await this.tasks.systemUpdate(ctx.id, { assignmentGroupId: await this.groupId(a.group) }, src, depth);
        return `group → ${a.group}`;
      case 'assign_user':
        await this.tasks.systemUpdate(ctx.id, { assignedToId: await this.userId(a.user) }, src, depth);
        return `assigned → ${a.user}`;
      case 'assign_least_loaded': {
        const gid = a.group ? await this.groupId(a.group) : ctx.assignmentGroupId;
        if (!gid) return 'no group to balance';
        const members = await this.prisma.groupMember.findMany({ where: { groupId: gid, user: { active: true, role: { in: ['AGENT', 'MANAGER', 'ADMIN'] } } }, include: { user: { select: { id: true, name: true } } } });
        if (!members.length) return 'group has no agents';
        const loads = await Promise.all(members.map(async (m) => ({
          user: m.user,
          open: await this.prisma.task.count({ where: { assignedToId: m.userId, state: { notIn: TERMINAL_STATES } } }),
        })));
        loads.sort((x, y) => x.open - y.open || x.user.name.localeCompare(y.user.name));
        await this.tasks.systemUpdate(ctx.id, { assignedToId: loads[0].user.id, assignmentGroupId: gid }, src, depth);
        return `least loaded → ${loads[0].user.name} (${loads[0].open} open)`;
      }
      case 'notify': {
        const ids = await this.recipients(a.to, ctx, !!a.includeActor);
        const n = await this.notifs.send(ids, a.template, ctx, { id: ctx.id, number: ctx.number });
        return `notified ${ids.length} via ${a.template} (${n})`;
      }
      case 'add_work_note':
        await this.tasks.systemNote(ctx.id, render(a.body, ctx));
        return 'work note';
      case 'escalate': {
        const parts: string[] = [];
        if (a.raisePriority !== false && ctx.priority > 1) {
          await this.tasks.systemUpdate(ctx.id, { priority: ctx.priority - 1 }, src, depth);
          parts.push(`priority ${ctx.priority} → ${ctx.priority - 1}`);
        }
        if (a.group) { await this.tasks.systemUpdate(ctx.id, { assignmentGroupId: await this.groupId(a.group) }, src, depth); parts.push(`group → ${a.group}`); }
        if (a.note) await this.tasks.systemNote(ctx.id, render(a.note, ctx));
        if (a.notify?.length && a.template) {
          const ids = await this.recipients(a.notify, ctx, !!a.includeActor);
          await this.notifs.send(ids, a.template, ctx, { id: ctx.id, number: ctx.number });
          parts.push(`notified ${ids.length}`);
        }
        return `escalated (${parts.join(', ') || 'note only'})`;
      }
    }
  }

  async recipients(specs: string[], ctx: any, includeActor = false): Promise<string[]> {
    const out = new Set<string>();
    const groupMembers = async () => (ctx.assignmentGroupId
      ? (await this.prisma.groupMember.findMany({ where: { groupId: ctx.assignmentGroupId, user: { active: true, role: { in: ['AGENT', 'MANAGER', 'ADMIN'] } } } })).map((m) => m.userId)
      : []);
    for (const s of specs) {
      if (s === 'caller') out.add(ctx.callerId);
      else if (s === 'opened_by') out.add(ctx.openedById);
      else if (s === 'assignee') ctx.assignedToId && out.add(ctx.assignedToId);
      else if (s === 'group_manager') ctx.assignmentGroup?.managerId && out.add(ctx.assignmentGroup.managerId);
      else if (s === 'group_members') (await groupMembers()).forEach((id) => out.add(id));
      else if (s === 'assignee_or_group') (ctx.assignedToId ? [ctx.assignedToId] : await groupMembers()).forEach((id) => out.add(id));
      else if (s === 'managers') (await this.prisma.user.findMany({ where: { role: 'MANAGER', active: true }, select: { id: true } })).forEach((u) => out.add(u.id));
      else if (s === 'admins') (await this.prisma.user.findMany({ where: { role: 'ADMIN', active: true }, select: { id: true } })).forEach((u) => out.add(u.id));
      else if (s.startsWith('user:')) out.add(await this.userId(s.slice(5)));
    }
    if (!includeActor && ctx.actor?.id) out.delete(ctx.actor.id);
    return [...out];
  }

  /** Dry run: would this rule's conditions match the task right now? (Used by the "Test" button.) */
  async test(ruleConditions: Condition, taskId: string) {
    const task = await this.loadTask(taskId);
    if (!task) throw new BadRequestException('Unknown task');
    const ctx = await this.buildContext({ id: 'test', type: 'test', payload: { taskId }, createdAt: new Date() }, task);
    return evaluate(ruleConditions, ctx);
  }
}
