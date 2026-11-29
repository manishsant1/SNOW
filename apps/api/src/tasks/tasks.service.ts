import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CommentKind, Prisma, TaskKind } from '@prisma/client';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, hasRole, ROLE_RANK } from '../common/auth.decorators';
import { paged, skipTake } from '../common/pagination';
import { EventBus } from '../events/event-bus';
import { PrismaService } from '../prisma/prisma.service';
import { toSlaView } from '../sla/sla.view';
import { CreateIncidentDto, IncidentListQuery, UpdateIncidentDto } from './incident.dto';
import { CALLER_TRANSITIONS, DEFAULT_GROUP_NAME, EVENTS, SORTABLE, TERMINAL_STATES } from './tasks.constants';

const personSel = { select: { id: true, name: true, email: true } };
const include = {
  caller: personSel,
  assignedTo: personSel,
  assignmentGroup: { select: { id: true, name: true } },
  incident: true,
  slas: { include: { slaDef: { include: { schedule: true } } }, orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.TaskInclude;

type Matrix = Map<string, number>;
let matrixCache: { at: number; m: Matrix } | null = null;

/** Pure: look up priority from the impact x urgency matrix. */
export function lookupPriority(matrix: Matrix, impact: number, urgency: number): number {
  return matrix.get(`${impact}:${urgency}`) ?? 4;
}

/** Merge task + extension scalars into one flat record. */
function flat(t: any) {
  if (!t) return t;
  const { incident, slas, ...r } = t;
  const rest = slas ? { ...r, slas: slas.map((s: any) => toSlaView(s)) } : r;
  return incident ? { ...rest, resolutionCode: incident.resolutionCode, resolutionNotes: incident.resolutionNotes, contactType: incident.contactType, problemId: incident.problemId } : rest;
}
const scalars = (t: any) => {
  const f = flat(t);
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v === null || typeof v !== 'object' || v instanceof Date));
};

@Injectable()
export class TasksService {
  constructor(private prisma: PrismaService, private audit: AuditService, private bus: EventBus) {}

  /** Response shape: end users never see SLA timers. */
  private out(t: any, actor: AuthUser) {
    const f = flat(t);
    if (actor.role === 'END_USER') delete f.slas;
    return f;
  }

  // ───────── helpers ─────────
  private async matrix(): Promise<Matrix> {
    if (matrixCache && Date.now() - matrixCache.at < 30_000) return matrixCache.m;
    const rows = await this.prisma.priorityMatrix.findMany();
    const m = new Map(rows.map((r) => [`${r.impact}:${r.urgency}`, r.priority]));
    matrixCache = { at: Date.now(), m };
    return m;
  }

  /** Row-level visibility. End users: their own. Agents: their groups' queues, their assignments, their own. */
  scope(actor: AuthUser): Prisma.TaskWhereInput {
    if (actor.role === 'END_USER') return { OR: [{ callerId: actor.id }, { openedById: actor.id }] };
    if (hasRole(actor, 'MANAGER')) return {};
    return { OR: [{ assignmentGroupId: { in: actor.groupIds } }, { assignedToId: actor.id }, { callerId: actor.id }] };
  }

  private async load(kind: TaskKind, idOrNumber: string, actor: AuthUser) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(idOrNumber);
    const task = await this.prisma.task.findFirst({
      where: { kind, ...(isId ? { id: idOrNumber } : { number: idOrNumber.toUpperCase() }), AND: [this.scope(actor)] },
      include,
    });
    if (!task) throw new NotFoundException('Record not found');
    return task;
  }

  private async assertGroup(id: string | null | undefined) {
    if (id && !(await this.prisma.group.findUnique({ where: { id }, select: { id: true } }))) throw new BadRequestException('Unknown assignment group');
  }

  private async checkAssignee(assigneeId: string, groupId: string | null | undefined) {
    const u = await this.prisma.user.findUnique({ where: { id: assigneeId }, include: { memberships: true } });
    if (!u || !u.active || ROLE_RANK[u.role] < ROLE_RANK.AGENT) throw new BadRequestException('Assignee must be an active agent');
    if (groupId && !u.memberships.some((m) => m.groupId === groupId)) {
      throw new BadRequestException('Assignee is not a member of the assignment group');
    }
  }

  // ───────── create ─────────
  async create(kind: TaskKind, dto: CreateIncidentDto, actor: AuthUser) {
    const isAgent = hasRole(actor, 'AGENT');
    let callerId = actor.id;
    if (dto.callerId && dto.callerId !== actor.id) {
      if (!isAgent) throw new ForbiddenException('Only agents can log on behalf of others');
      if (!(await this.prisma.user.findUnique({ where: { id: dto.callerId } }))) throw new BadRequestException('Unknown caller');
      callerId = dto.callerId;
    }
    if (!isAgent && (dto.assignedToId || dto.assignmentGroupId)) throw new ForbiddenException('Assignment is restricted to agents');

    await this.assertGroup(dto.assignmentGroupId);
    let groupId = dto.assignmentGroupId ?? null;
    if (!groupId) groupId = (await this.prisma.group.findUnique({ where: { name: DEFAULT_GROUP_NAME } }))?.id ?? null;
    if (dto.assignedToId) await this.checkAssignee(dto.assignedToId, groupId);

    const impact = dto.impact ?? 3;
    const urgency = dto.urgency ?? 3;
    const priority = lookupPriority(await this.matrix(), impact, urgency);
    const state = dto.assignedToId ? 'In Progress' : 'New';

    const created = await this.prisma.$transaction(async (tx) => {
      const seq = await tx.sequence.update({ where: { kind }, data: { lastValue: { increment: 1 } } });
      const t = await tx.task.create({
        data: {
          kind,
          number: `${seq.prefix}${String(seq.lastValue).padStart(7, '0')}`,
          shortDescription: dto.shortDescription,
          description: dto.description,
          category: dto.category,
          subcategory: dto.subcategory,
          state, impact, urgency, priority,
          callerId, openedById: actor.id,
          assignedToId: dto.assignedToId,
          assignmentGroupId: groupId,
          incident: { create: { contactType: dto.contactType ?? (isAgent ? 'phone' : 'self-service') } },
        },
        include,
      });
      await this.audit.record('Task', t.id, 'create', actor.id, diffObjects(null, scalars(t)), tx);
      await this.bus.enqueue(tx, EVENTS.created, { taskId: t.id, kind, actorId: actor.id, depth: 0 });
      return t;
    }, { timeout: 20_000 });
    void this.bus.kick();
    return this.out(created, actor);
  }

  // ───────── read ─────────
  async list(kind: TaskKind, q: IncidentListQuery, actor: AuthUser) {
    const csv = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);
    const and: Prisma.TaskWhereInput[] = [this.scope(actor)];
    const states = csv(q.state);
    const prios = csv(q.priority).map(Number).filter((n) => !Number.isNaN(n));
    if (states.length) and.push({ state: { in: states } });
    if (prios.length) and.push({ priority: { in: prios } });
    if (q.open === 'true') and.push({ state: { notIn: TERMINAL_STATES } });
    if (q.assignmentGroupId) and.push({ assignmentGroupId: q.assignmentGroupId });
    if (q.assignedToId === 'me') and.push({ assignedToId: actor.id });
    else if (q.assignedToId === 'unassigned') and.push({ assignedToId: null });
    else if (q.assignedToId) and.push({ assignedToId: q.assignedToId });
    if (q.callerId) and.push({ callerId: q.callerId });
    if (q.category) and.push({ category: q.category });
    if (q.q) {
      const c = { contains: q.q, mode: 'insensitive' as const };
      and.push({ OR: [{ number: c }, { shortDescription: c }, { description: c }] });
    }
    const where: Prisma.TaskWhereInput = { kind, AND: and };

    let orderBy: Prisma.TaskOrderByWithRelationInput[] = [{ openedAt: 'desc' }];
    if (q.sort) {
      const desc = q.sort.startsWith('-');
      const field = q.sort.replace(/^-/, '');
      if (!SORTABLE.includes(field)) throw new BadRequestException(`Cannot sort by ${field}`);
      orderBy = [{ [field]: desc ? 'desc' : 'asc' }, { number: 'desc' }];
    }
    const [rows, total] = await Promise.all([
      this.prisma.task.findMany({ where, orderBy, include, ...skipTake(q) }),
      this.prisma.task.count({ where }),
    ]);
    return paged(rows.map((r) => this.out(r, actor)), total, q);
  }

  async get(kind: TaskKind, idOrNumber: string, actor: AuthUser) {
    return this.out(await this.load(kind, idOrNumber, actor), actor);
  }

  // ───────── update (fields + workflow) ─────────
  async update(kind: TaskKind, idOrNumber: string, dto: UpdateIncidentDto, actor: AuthUser) {
    const task = await this.load(kind, idOrNumber, actor);
    const before = scalars(task);
    const isAgent = hasRole(actor, 'AGENT');
    const { version, state: toState, resolutionCode, resolutionNotes, ...fields } = dto;
    const touched = Object.entries({ ...fields, state: toState, resolutionCode, resolutionNotes }).filter(([, v]) => v !== undefined);

    if (!isAgent) {
      // End users may only close or reopen their own resolved ticket.
      if (touched.some(([k]) => k !== 'state')) throw new ForbiddenException('End users cannot edit fields');
      if (task.callerId !== actor.id) throw new ForbiddenException();
    }
    if (version !== undefined && version !== task.version) {
      throw new ConflictException('This record was changed by someone else. Reload and try again.');
    }
    if (!touched.length) return this.out(task, actor);

    const taskData: Prisma.TaskUncheckedUpdateInput = {};
    const extData: Prisma.IncidentExtUpdateInput = {};
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) (taskData as any)[k] = v;
    if (resolutionCode !== undefined) extData.resolutionCode = resolutionCode;
    if (resolutionNotes !== undefined) extData.resolutionNotes = resolutionNotes;

    // assignment consistency
    await this.assertGroup(fields.assignmentGroupId);
    let groupId = task.assignmentGroupId;
    let assigneeId = task.assignedToId;
    if (fields.assignmentGroupId !== undefined) groupId = fields.assignmentGroupId;
    if (fields.assignedToId !== undefined) assigneeId = fields.assignedToId;
    if (fields.assignmentGroupId !== undefined && fields.assignedToId === undefined && assigneeId && groupId) {
      const member = await this.prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: assigneeId } } });
      if (!member) assigneeId = null; // reassigning to a group the assignee isn't in clears the assignee
    }

    // workflow
    const changingState = toState !== undefined && toState !== task.state;
    if (changingState) {
      const tr = await this.prisma.stateTransition.findUnique({
        where: { kind_fromState_toState: { kind, fromState: task.state, toState: toState! } },
      });
      if (!tr) throw new BadRequestException(`Cannot move from "${task.state}" to "${toState}"`);
      const callerOk = task.callerId === actor.id && CALLER_TRANSITIONS.some(([f, t]) => f === task.state && t === toState);
      if (!callerOk && ROLE_RANK[actor.role] < ROLE_RANK[tr.minRole]) throw new ForbiddenException('Your role cannot make this transition');

      if (toState === 'In Progress' && !assigneeId && isAgent) assigneeId = actor.id; // pick up the ticket
      const merged: Record<string, unknown> = {
        ...before, ...fields, assignedToId: assigneeId,
        resolutionCode: resolutionCode ?? task.incident?.resolutionCode,
        resolutionNotes: resolutionNotes ?? task.incident?.resolutionNotes,
      };
      const missing = tr.requiredFields.filter((f) => merged[f] === null || merged[f] === undefined || merged[f] === '');
      if (!callerOk && missing.length) throw new BadRequestException(`Required to move to "${toState}": ${missing.join(', ')}`);

      taskData.state = toState;
      const now = new Date();
      if (toState === 'Resolved') taskData.resolvedAt = now;
      if (toState === 'Closed') { taskData.closedAt = now; if (!task.resolvedAt) taskData.resolvedAt = now; }
      if (task.state === 'Resolved' && toState === 'In Progress') { taskData.resolvedAt = null; taskData.closedAt = null; }
      if (toState !== 'On Hold') taskData.onHoldReason = null;
    } else if (toState !== undefined && !isAgent) {
      throw new BadRequestException('No state change');
    }

    if (assigneeId) await this.checkAssignee(assigneeId, groupId);
    taskData.assignedToId = assigneeId;

    if (fields.impact !== undefined || fields.urgency !== undefined) {
      taskData.priority = lookupPriority(await this.matrix(), fields.impact ?? task.impact, fields.urgency ?? task.urgency);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.task.update({
        where: { id: task.id },
        data: { ...taskData, version: { increment: 1 }, ...(Object.keys(extData).length ? { incident: { update: extData } } : {}) },
        include,
      });
      const diff: Record<string, any> = diffObjects(before, scalars(u));
      delete diff.version;
      await this.audit.record('Task', task.id, changingState ? 'state_change' : 'update', actor.id, diff, tx);
      await this.bus.enqueue(tx, EVENTS.updated, { taskId: task.id, kind, changes: diff, actorId: actor.id, depth: 0 });
      if (changingState) await this.bus.enqueue(tx, EVENTS.stateChanged, { taskId: task.id, kind, from: task.state, to: toState, actorId: actor.id, depth: 0 });
      return u;
    }, { timeout: 20_000 });
    void this.bus.kick();
    return this.out(updated, actor);
  }

  /**
   * Update performed by automation (rules engine), bypassing the user workflow and role checks.
   * Audited as a rule update; emits task.updated with depth+1 so rules cannot loop forever.
   * Priority is derived from impact/urgency unless set explicitly.
   */
  async systemUpdate(taskId: string, patch: { assignmentGroupId?: string | null; assignedToId?: string | null; category?: string; impact?: number; urgency?: number; priority?: number }, source: string, depth: number) {
    const task = await this.prisma.task.findUnique({ where: { id: taskId }, include });
    if (!task) return null;
    const data: Prisma.TaskUncheckedUpdateInput = {};
    const { priority, ...rest } = patch;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined && (task as any)[k] !== v) (data as any)[k] = v;
    if (patch.assignmentGroupId !== undefined && patch.assignedToId === undefined && task.assignedToId && patch.assignmentGroupId) {
      const m = await this.prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: patch.assignmentGroupId, userId: task.assignedToId } } });
      if (!m) data.assignedToId = null;
    }
    if (patch.impact !== undefined || patch.urgency !== undefined) {
      data.priority = lookupPriority(await this.matrix(), patch.impact ?? task.impact, patch.urgency ?? task.urgency);
    }
    if (priority !== undefined) data.priority = Math.min(5, Math.max(1, priority));
    if (data.priority === task.priority) delete data.priority;
    if (!Object.keys(data).length) return flat(task); // nothing to change: no event, no loop
    if (data.assignedToId) await this.checkAssignee(data.assignedToId as string, (data.assignmentGroupId as string | undefined) ?? task.assignmentGroupId);

    const before = scalars(task);
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.task.update({ where: { id: taskId }, data: { ...data, version: { increment: 1 } }, include });
      const diff: Record<string, any> = diffObjects(before, scalars(u));
      delete diff.version;
      await this.audit.record('Task', taskId, 'rule_update', null, { ...diff, _source: source }, tx);
      await this.bus.enqueue(tx, EVENTS.updated, { taskId, kind: task.kind, changes: diff, actorId: null, depth: depth + 1 });
      return u;
    }, { timeout: 20_000 });
    void this.bus.kick();
    return flat(updated);
  }

  async bulkUpdate(kind: TaskKind, ids: string[], patch: UpdateIncidentDto, actor: AuthUser) {
    const results: { id: string; ok: boolean; error?: string }[] = [];
    for (const id of ids) {
      try {
        await this.update(kind, id, { ...patch }, actor);
        results.push({ id, ok: true });
      } catch (e: any) {
        results.push({ id, ok: false, error: e.response?.message ?? e.message });
      }
    }
    return { results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
  }

  // ───────── comments & activity ─────────
  async addComment(kind: TaskKind, idOrNumber: string, ck: CommentKind, body: string, actor: AuthUser) {
    const task = await this.load(kind, idOrNumber, actor);
    if (ck === 'WORK_NOTE' && !hasRole(actor, 'AGENT')) throw new ForbiddenException('Work notes are internal');
    if (task.state === 'Closed') throw new BadRequestException('Ticket is closed');
    const c = await this.prisma.$transaction(async (tx) => {
      const created = await tx.taskComment.create({
        data: { taskId: task.id, authorId: actor.id, kind: ck, body },
        include: { author: { select: { id: true, name: true } } },
      });
      await this.bus.enqueue(tx, EVENTS.commented, { taskId: task.id, kind, commentId: created.id, commentKind: ck, authorId: actor.id, byCaller: actor.id === task.callerId, depth: 0 });
      return created;
    }, { timeout: 20_000 });
    void this.bus.kick();
    return c;
  }

  /** Internal work note authored by the built-in System user (used by automation). */
  async systemNote(taskId: string, body: string) {
    const sys = await this.prisma.user.findUnique({ where: { email: 'system@itsm.local' } });
    if (!sys) throw new Error('System user missing; run the seed');
    return this.prisma.taskComment.create({ data: { taskId, authorId: sys.id, kind: 'WORK_NOTE', body } });
  }

  /** Unified timeline: comments, work notes (agents only) and field changes (agents only). */
  async activity(kind: TaskKind, idOrNumber: string, actor: AuthUser) {
    const task = await this.load(kind, idOrNumber, actor);
    const agent = hasRole(actor, 'AGENT');
    const [comments, audits] = await Promise.all([
      this.prisma.taskComment.findMany({
        where: { taskId: task.id, ...(agent ? {} : { kind: 'COMMENT' }) },
        include: { author: { select: { id: true, name: true } } },
      }),
      agent ? this.audit.forEntity('Task', task.id) : Promise.resolve([]),
    ]);
    const actorIds = [...new Set(audits.map((a) => a.actorId).filter(Boolean) as string[])];
    const actors = await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } });
    const nameOf = new Map(actors.map((a) => [a.id, a.name]));
    const items = [
      ...comments.map((c) => ({
        type: c.kind === 'WORK_NOTE' ? 'work_note' : 'comment', id: c.id, at: c.createdAt, actor: c.author, body: c.body,
      })),
      ...audits.map((a) => ({
        type: 'change', id: a.id, at: a.at, action: a.action,
        actor: a.actorId ? { id: a.actorId, name: nameOf.get(a.actorId) ?? 'Unknown' } : { id: 'automation', name: a.action === 'rule_update' ? `Automation: ${(a.diff as any)?._source ?? 'rule'}` : 'System' },
        changes: a.diff ? Object.fromEntries(Object.entries(a.diff as object).filter(([k]) => !k.startsWith('_'))) : a.diff,
      })),
    ];
    return items.sort((x, y) => +new Date(y.at) - +new Date(x.at));
  }

  async meta(kind: TaskKind) {
    const [transitions, matrix] = await Promise.all([
      this.prisma.stateTransition.findMany({ where: { kind }, orderBy: { fromState: 'asc' } }),
      this.prisma.priorityMatrix.findMany(),
    ]);
    return { transitions, matrix };
  }
}
