import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TaskKind } from '@prisma/client';
import { AuditService, diffObjects } from '../audit/audit.service';
import { AuthUser, hasRole, ROLE_RANK } from '../common/auth.decorators';
import { paged, PageQuery, skipTake } from '../common/pagination';
import { EventBus } from '../events/event-bus';
import { render } from '../notifications/render';
import { PrismaService } from '../prisma/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { FormField, validateFormSchema, validateSubmission, visibleFields } from './form';
import { activeSteps, ApprovalPolicy, FulfillmentTemplate, planApprovals, planStages, validatePolicy, validateTemplate } from './workflow';

export const REQUEST_TERMINAL = ['Fulfilled', 'Closed Incomplete', 'Rejected', 'Cancelled'];
const DESK = 'Service Desk';
const TASK_CLOSED = ['Closed Complete', 'Closed Incomplete'];

type Tx = Prisma.TransactionClient;
const TX_OPT = { timeout: 20_000 };
const personSel = { select: { id: true, name: true, email: true } };

export interface ItemInput {
  categoryId: string; name: string; shortDescription: string; description?: string; icon?: string; active?: boolean;
  formSchema: unknown; approvalPolicy: unknown; fulfillmentTemplate: unknown;
}

/** Human-readable answers: label + display value for each visible, answered field. */
export function labelled(schema: FormField[], values: Record<string, unknown>) {
  return visibleFields(schema, values)
    .filter((f) => values[f.key] !== undefined && values[f.key] !== '' && !(Array.isArray(values[f.key]) && !(values[f.key] as unknown[]).length))
    .map((f) => {
      const v = values[f.key];
      return { key: f.key, label: f.label, type: f.type, value: Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v) };
    });
}

@Injectable()
export class CatalogService {
  constructor(private prisma: PrismaService, private audit: AuditService, private bus: EventBus, private tasks: TasksService) {}

  // ═════════════ catalog browsing ═════════════
  async browse() {
    return this.prisma.catalogCategory.findMany({
      orderBy: [{ order: 'asc' }, { name: 'asc' }],
      include: { items: { where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, shortDescription: true, icon: true, categoryId: true } } },
    });
  }

  async getItem(id: string) {
    const item = await this.prisma.catalogItem.findUnique({ where: { id }, include: { category: { select: { id: true, name: true } } } });
    if (!item || !item.active) throw new NotFoundException('Catalog item not found');
    const policy = item.approvalPolicy as unknown as ApprovalPolicy;
    const { fulfillmentTemplate, approvalPolicy, ...pub } = item;
    return {
      ...pub,
      // a summary only: enough for people to know what happens next, without internal routing detail
      approvalSteps: (policy.steps ?? []).map((s) => ({ name: s.name, conditional: !!s.when })),
      fulfillmentSteps: ((fulfillmentTemplate as unknown as FulfillmentTemplate).tasks ?? []).length,
    };
  }

  // ═════════════ catalog administration ═════════════
  adminItems() {
    return this.prisma.catalogItem.findMany({ include: { category: { select: { id: true, name: true } }, _count: { select: { requests: true } } }, orderBy: [{ category: { name: 'asc' } }, { name: 'asc' }] });
  }

  private async checkDefinition(d: Partial<ItemInput>) {
    const errs: string[] = [];
    if (d.formSchema !== undefined) errs.push(...validateFormSchema(d.formSchema));
    if (d.approvalPolicy !== undefined) {
      errs.push(...validatePolicy(d.approvalPolicy));
      for (const s of (d.approvalPolicy as ApprovalPolicy).steps ?? []) {
        if (s.type === 'group' && s.group && !(await this.prisma.group.findUnique({ where: { name: s.group } }))) errs.push(`Approval step "${s.name}": unknown group "${s.group}"`);
        if (s.type === 'user' && s.user && !(await this.prisma.user.findUnique({ where: { email: s.user.toLowerCase() } }))) errs.push(`Approval step "${s.name}": unknown user "${s.user}"`);
        if (s.type === 'requester_manager' && s.fallbackGroup && !(await this.prisma.group.findUnique({ where: { name: s.fallbackGroup } }))) errs.push(`Approval step "${s.name}": unknown group "${s.fallbackGroup}"`);
      }
    }
    if (d.fulfillmentTemplate !== undefined) {
      errs.push(...validateTemplate(d.fulfillmentTemplate));
      for (const t of (d.fulfillmentTemplate as FulfillmentTemplate).tasks ?? []) {
        if (t.group && !(await this.prisma.group.findUnique({ where: { name: t.group } }))) errs.push(`Fulfillment task "${t.name}": unknown group "${t.group}"`);
      }
    }
    if (d.categoryId && !(await this.prisma.catalogCategory.findUnique({ where: { id: d.categoryId } }))) errs.push('Unknown category');
    if (errs.length) throw new BadRequestException({ message: errs.join('; '), errors: errs });
  }

  async createItem(d: ItemInput, actor: AuthUser) {
    await this.checkDefinition(d);
    const item = await this.prisma.catalogItem.create({ data: d as any });
    await this.audit.record('CatalogItem', item.id, 'create', actor.id, diffObjects(null, item as any));
    return item;
  }

  async updateItem(id: string, d: Partial<ItemInput>, actor: AuthUser) {
    const before = await this.prisma.catalogItem.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    await this.checkDefinition(d);
    const after = await this.prisma.catalogItem.update({ where: { id }, data: d as any });
    await this.audit.record('CatalogItem', id, 'update', actor.id, diffObjects(before as any, after as any));
    return after;
  }

  async deleteItem(id: string, actor: AuthUser) {
    const item = await this.prisma.catalogItem.findUnique({ where: { id }, include: { _count: { select: { requests: true } } } });
    if (!item) throw new NotFoundException();
    if (item._count.requests) {
      await this.prisma.catalogItem.update({ where: { id }, data: { active: false } });
      await this.audit.record('CatalogItem', id, 'retire', actor.id, { active: { from: true, to: false } });
      return { deleted: false, retired: true };
    }
    await this.prisma.catalogItem.delete({ where: { id } });
    await this.audit.record('CatalogItem', id, 'delete', actor.id, diffObjects(item as any, null));
    return { deleted: true, retired: false };
  }

  // ═════════════ submitting a request ═════════════
  private async nextNumber(tx: Tx, kind: TaskKind) {
    const seq = await tx.sequence.update({ where: { kind }, data: { lastValue: { increment: 1 } } });
    return `${seq.prefix}${String(seq.lastValue).padStart(7, '0')}`;
  }

  async submit(itemId: string, variables: Record<string, unknown>, requestedForId: string | undefined, actor: AuthUser) {
    const item = await this.prisma.catalogItem.findUnique({ where: { id: itemId } });
    if (!item || !item.active) throw new NotFoundException('Catalog item not found');
    const { values, errors } = validateSubmission(item.formSchema as unknown as FormField[], variables ?? {});
    if (Object.keys(errors).length) throw new BadRequestException({ message: 'Please correct the highlighted fields', errors });

    let forId = actor.id;
    if (requestedForId && requestedForId !== actor.id) {
      if (!hasRole(actor, 'AGENT')) throw new ForbiddenException('Only agents can request on behalf of someone else');
      if (!(await this.prisma.user.findUnique({ where: { id: requestedForId } }))) throw new BadRequestException('Unknown user');
      forId = requestedForId;
    }
    const desk = await this.prisma.group.findUnique({ where: { name: DESK } });
    const summary = labelled(item.formSchema as unknown as FormField[], values).map((x) => `${x.label}: ${x.value}`).join('\n');

    const { req, ritm } = await this.prisma.$transaction(async (tx) => {
      const base = { shortDescription: item.name, description: summary || null, state: 'Pending Approval', priority: 4, callerId: forId, openedById: actor.id, assignmentGroupId: desk?.id ?? null, category: 'Service Request' };
      const req = await tx.task.create({ data: { ...base, kind: 'REQUEST', number: await this.nextNumber(tx, 'REQUEST'), requestExt: { create: { requestedForId: forId } } } });
      const ritm = await tx.task.create({
        data: {
          ...base, kind: 'REQUEST_ITEM', number: await this.nextNumber(tx, 'REQUEST_ITEM'), parentId: req.id,
          requestItem: { create: { requestId: req.id, catalogItemId: item.id, variables: values as Prisma.InputJsonValue } },
        },
      });
      for (const t of [req, ritm]) {
        await this.audit.record('Task', t.id, 'create', actor.id, { number: { from: null, to: t.number }, state: { from: null, to: t.state }, item: { from: null, to: item.name } }, tx);
        await this.bus.enqueue(tx, 'task.created', { taskId: t.id, kind: t.kind, actorId: actor.id, depth: 0 });
      }
      return { req, ritm };
    }, TX_OPT);

    await this.advance(ritm.id, actor.id);
    void this.bus.kick();
    return this.getRequest(req.id, actor);
  }

  // ═════════════ workflow engine ═════════════
  private async setItemState(ritmId: string, to: string, actorId: string | null, extra: Prisma.TaskUncheckedUpdateInput = {}) {
    const ritm = await this.prisma.task.findUnique({ where: { id: ritmId } });
    if (!ritm || ritm.state === to) return;
    const closing = REQUEST_TERMINAL.includes(to);
    const data: Prisma.TaskUncheckedUpdateInput = { state: to, version: { increment: 1 }, ...(closing ? { closedAt: new Date(), resolvedAt: to === 'Fulfilled' ? new Date() : undefined } : {}), ...extra };
    await this.prisma.$transaction(async (tx) => {
      for (const id of [ritm.id, ritm.parentId].filter(Boolean) as string[]) {
        await tx.task.update({ where: { id }, data });
        await this.audit.record('Task', id, 'state_change', actorId, { state: { from: ritm.state, to } }, tx);
      }
      await this.bus.enqueue(tx, 'ritm.state_changed', { taskId: ritm.id, requestId: ritm.parentId, from: ritm.state, to, actorId, depth: 0 });
    }, TX_OPT);
  }

  /**
   * Move a request item forward as far as it can currently go. Idempotent: safe to call after
   * every approval decision and every fulfillment task update.
   */
  async advance(ritmId: string, actorId: string | null) {
    const ritm = await this.prisma.task.findUnique({ where: { id: ritmId }, include: { requestItem: { include: { catalogItem: true } } } });
    if (!ritm?.requestItem || REQUEST_TERMINAL.includes(ritm.state)) return;
    const vars = ritm.requestItem.variables as Record<string, unknown>;
    const policy = ritm.requestItem.catalogItem.approvalPolicy as unknown as ApprovalPolicy;
    const template = ritm.requestItem.catalogItem.fulfillmentTemplate as unknown as FulfillmentTemplate;
    const steps = activeSteps(policy, vars);
    const approvals = await this.prisma.approval.findMany({ where: { taskId: ritm.id } });
    const plan = planApprovals(steps, approvals);

    if (plan.status === 'rejected') return; // handled when the decision was made
    if (plan.status === 'start') {
      await this.startStep(ritm, policy.steps[plan.step], plan.step);
      await this.prisma.requestItemExt.update({ where: { taskId: ritm.id }, data: { approvalState: 'requested' } });
      await this.setItemState(ritm.id, 'Pending Approval', actorId);
      return;
    }
    if (plan.status === 'waiting') return;

    // approved (or nothing to approve)
    const approvalState = steps.length ? 'approved' : 'not_required';
    if (ritm.requestItem.approvalState !== approvalState) {
      await this.prisma.requestItemExt.update({ where: { taskId: ritm.id }, data: { approvalState } });
    }
    await this.ensureTasks(ritm, template, vars);
    if (ritm.state === 'Pending Approval') await this.setItemState(ritm.id, 'In Progress', actorId);

    const kids = await this.prisma.task.findMany({ where: { parentId: ritm.id, kind: 'CATALOG_TASK' }, include: { fulfillment: true } });
    const stage = planStages(kids.map((k) => ({ id: k.id, stage: k.fulfillment?.stage ?? 1, state: k.state })));
    if (stage.action === 'open') {
      for (const id of stage.ids) {
        await this.prisma.task.update({ where: { id }, data: { state: 'Open', openedAt: new Date(), version: { increment: 1 } } });
        await this.audit.record('Task', id, 'state_change', null, { state: { from: 'Pending', to: 'Open' } });
        await this.bus.publish('catalog_task.opened', { taskId: id, requestId: ritm.parentId, depth: 0 });
      }
    } else if (stage.action === 'incomplete') {
      await this.prisma.task.updateMany({ where: { parentId: ritm.id, kind: 'CATALOG_TASK', state: { in: ['Pending', 'Open', 'In Progress'] } }, data: { state: 'Cancelled', closedAt: new Date() } });
      await this.setItemState(ritm.id, 'Closed Incomplete', actorId);
    } else if (stage.action === 'done') {
      await this.setItemState(ritm.id, 'Fulfilled', actorId);
    }
  }

  private async startStep(ritm: { id: string; callerId: string }, step: ApprovalPolicy['steps'][number], index: number) {
    let approverId: string | null = null;
    let groupName: string | null = null;
    if (step.type === 'group') groupName = step.group!;
    else if (step.type === 'user') {
      const u = await this.prisma.user.findUnique({ where: { email: step.user!.toLowerCase() } });
      if (!u || !u.active) throw new BadRequestException(`Approver ${step.user} is not available`);
      approverId = u.id;
    } else {
      const requester = await this.prisma.user.findUnique({ where: { id: ritm.callerId }, include: { manager: true } });
      if (requester?.manager?.active && requester.manager.id !== requester.id) approverId = requester.manager.id;
      else groupName = step.fallbackGroup ?? DESK; // no usable manager: the service desk decides
    }
    const approverGroupId = groupName ? (await this.prisma.group.findUnique({ where: { name: groupName } }))?.id ?? null : null;
    if (!approverId && !approverGroupId) throw new BadRequestException(`No approver found for step "${step.name}"`);
    const row = await this.prisma.approval.create({ data: { taskId: ritm.id, step: index, stepName: step.name, approverId, approverGroupId } });
    await this.audit.record('Task', ritm.id, 'approval_requested', null, { approval: { from: null, to: step.name } });
    await this.bus.publish('approval.requested', { approvalId: row.id, taskId: ritm.id, depth: 0 });
  }

  private async ensureTasks(ritm: { id: string; callerId: string }, template: FulfillmentTemplate, vars: Record<string, unknown>) {
    if ((await this.prisma.task.count({ where: { parentId: ritm.id, kind: 'CATALOG_TASK' } })) > 0) return;
    const requester = await this.prisma.user.findUnique({ where: { id: ritm.callerId }, select: { name: true, email: true } });
    const ctx = { variables: vars, requester };
    for (const t of template.tasks ?? []) {
      const group = await this.prisma.group.findUnique({ where: { name: t.group } });
      await this.prisma.$transaction(async (tx) => {
        const task = await tx.task.create({
          data: {
            kind: 'CATALOG_TASK', number: await this.nextNumber(tx, 'CATALOG_TASK'), shortDescription: render(t.name, ctx), description: t.description ? render(t.description, ctx) : null,
            state: 'Pending', priority: 4, callerId: ritm.callerId, openedById: ritm.callerId, assignmentGroupId: group?.id ?? null, parentId: ritm.id,
            fulfillment: { create: { stage: t.stage } },
          },
        });
        await this.audit.record('Task', task.id, 'create', null, { number: { from: null, to: task.number }, state: { from: null, to: 'Pending' } }, tx);
      }, TX_OPT);
    }
  }

  // ═════════════ approvals ═════════════
  private approvalWhere(actor: AuthUser, state?: string): Prisma.ApprovalWhereInput {
    return { ...(state && state !== 'all' ? { state } : {}), OR: [{ approverId: actor.id }, { approverGroupId: { in: actor.groupIds } }] };
  }

  async myApprovals(actor: AuthUser, state = 'requested') {
    const rows = await this.prisma.approval.findMany({
      where: this.approvalWhere(actor, state),
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        approverGroup: { select: { name: true } },
        task: { include: { caller: personSel, parent: { select: { number: true } }, requestItem: { include: { catalogItem: { select: { name: true, formSchema: true } } } } } },
      },
    });
    return rows.map((a) => ({
      id: a.id, state: a.state, stepName: a.stepName, comments: a.comments, createdAt: a.createdAt, decidedAt: a.decidedAt,
      viaGroup: a.approverGroup?.name ?? null,
      request: {
        number: a.task.parent?.number ?? a.task.number, itemNumber: a.task.number, item: a.task.requestItem?.catalogItem.name, requester: a.task.caller,
        details: labelled(a.task.requestItem!.catalogItem.formSchema as unknown as FormField[], a.task.requestItem!.variables as Record<string, unknown>),
      },
    }));
  }

  approvalCount(actor: AuthUser) {
    return this.prisma.approval.count({ where: { ...this.approvalWhere(actor, 'requested'), task: { callerId: { not: actor.id } } } });
  }

  async decide(id: string, decision: 'approved' | 'rejected', comments: string | undefined, actor: AuthUser) {
    const a = await this.prisma.approval.findUnique({ where: { id }, include: { task: true } });
    if (!a || !(a.approverId === actor.id || (a.approverGroupId && actor.groupIds.includes(a.approverGroupId)))) throw new NotFoundException('Approval not found');
    if (a.state !== 'requested') throw new ConflictException(`This approval was already ${a.state}`);
    if (a.task.callerId === actor.id) throw new ForbiddenException('You cannot approve your own request');
    if (decision === 'rejected' && !comments?.trim()) throw new BadRequestException('Please say why you are rejecting this request');
    if (REQUEST_TERMINAL.includes(a.task.state)) throw new ConflictException('This request is no longer open');

    await this.prisma.$transaction(async (tx) => {
      const won = await tx.approval.updateMany({ where: { id, state: 'requested' }, data: { state: decision, comments: comments?.trim() || null, decidedById: actor.id, decidedAt: new Date() } });
      if (!won.count) throw new ConflictException('Someone else already decided this approval');
      await tx.approval.updateMany({ where: { taskId: a.taskId, step: a.step, state: 'requested' }, data: { state: 'cancelled' } }); // group siblings
      if (decision === 'rejected') await tx.approval.updateMany({ where: { taskId: a.taskId, state: 'requested' }, data: { state: 'cancelled' } });
      await this.audit.record('Task', a.taskId, 'approval_decided', actor.id, { approval: { from: a.stepName, to: `${decision}${comments ? `: ${comments}` : ''}` } }, tx);
      await this.bus.enqueue(tx, 'approval.decided', { approvalId: id, taskId: a.taskId, decision, actorId: actor.id, depth: 0 });
    }, TX_OPT);

    if (decision === 'rejected') {
      await this.prisma.requestItemExt.update({ where: { taskId: a.taskId }, data: { approvalState: 'rejected' } });
      await this.setItemState(a.taskId, 'Rejected', actor.id);
    } else {
      await this.advance(a.taskId, actor.id);
    }
    void this.bus.kick();
    return { ok: true, decision };
  }

  // ═════════════ reading requests ═════════════
  async list(q: PageQuery & { state?: string; mine?: string; open?: string }, actor: AuthUser) {
    const and: Prisma.TaskWhereInput[] = [this.tasks.scope(actor)];
    const states = q.state ? q.state.split(',') : [];
    if (states.length) and.push({ state: { in: states } });
    if (q.open === 'true') and.push({ state: { notIn: REQUEST_TERMINAL } });
    if (q.mine === 'true') and.push({ callerId: actor.id });
    if (q.q) { const c = { contains: q.q, mode: 'insensitive' as const }; and.push({ OR: [{ number: c }, { shortDescription: c }] }); }
    const where: Prisma.TaskWhereInput = { kind: 'REQUEST', AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.task.findMany({
        where, orderBy: { openedAt: 'desc' }, ...skipTake(q),
        include: { caller: personSel, children: { where: { kind: 'REQUEST_ITEM' }, select: { number: true, requestItem: { select: { approvalState: true, catalogItem: { select: { name: true, icon: true } } } } } } },
      }),
      this.prisma.task.count({ where }),
    ]);
    return paged(rows.map((r) => ({
      id: r.id, number: r.number, shortDescription: r.shortDescription, state: r.state, openedAt: r.openedAt, updatedAt: r.updatedAt, caller: r.caller,
      itemNumber: r.children[0]?.number, item: r.children[0]?.requestItem?.catalogItem.name, approvalState: r.children[0]?.requestItem?.approvalState,
    })), total, q);
  }

  /** Accepts a REQ id/number or the RITM number; always returns the request with its single item. */
  async getRequest(ref: string, actor: AuthUser) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(ref);
    let task = await this.prisma.task.findFirst({ where: { ...(isId ? { id: ref } : { number: ref.toUpperCase() }), kind: { in: ['REQUEST', 'REQUEST_ITEM'] }, AND: [this.tasks.scope(actor)] } });
    if (task?.kind === 'REQUEST_ITEM' && task.parentId) task = await this.prisma.task.findFirst({ where: { id: task.parentId, AND: [this.tasks.scope(actor)] } });
    if (!task) throw new NotFoundException('Request not found');
    const agent = hasRole(actor, 'AGENT');
    const [req, ritm] = await Promise.all([
      this.prisma.task.findUniqueOrThrow({ where: { id: task.id }, include: { caller: personSel, openedBy: personSel, requestExt: true } }),
      this.prisma.task.findFirstOrThrow({ where: { parentId: task.id, kind: 'REQUEST_ITEM' }, include: { requestItem: { include: { catalogItem: { select: { id: true, name: true, icon: true, formSchema: true } } } } } }),
    ]);
    const [approvals, kids] = await Promise.all([
      this.prisma.approval.findMany({ where: { taskId: ritm.id }, orderBy: [{ step: 'asc' }, { createdAt: 'asc' }], include: { approver: personSel, approverGroup: { select: { name: true } }, decidedBy: personSel } }),
      this.prisma.task.findMany({ where: { parentId: ritm.id, kind: 'CATALOG_TASK' }, include: { fulfillment: true, assignedTo: personSel, assignmentGroup: { select: { name: true } } }, orderBy: { number: 'asc' } }),
    ]);
    const item = ritm.requestItem!;
    return {
      id: req.id, number: req.number, state: req.state, shortDescription: req.shortDescription, openedAt: req.openedAt, closedAt: req.closedAt, version: req.version,
      requester: req.caller, openedBy: req.openedBy,
      item: { id: item.catalogItem.id, name: item.catalogItem.name, icon: item.catalogItem.icon, number: ritm.number, approvalState: item.approvalState,
        answers: labelled(item.catalogItem.formSchema as unknown as FormField[], item.variables as Record<string, unknown>) },
      approvals: approvals.map((a) => ({
        id: a.id, step: a.step, stepName: a.stepName, state: a.state, comments: a.comments, decidedAt: a.decidedAt,
        approver: a.approver ?? (a.approverGroup ? { name: `${a.approverGroup.name} (any member)` } : null), decidedBy: a.decidedBy,
      })),
      tasks: kids.map((k) => ({
        id: k.id, number: k.number, shortDescription: k.shortDescription, state: k.state, stage: k.fulfillment?.stage ?? 1,
        ...(agent ? { assignedTo: k.assignedTo, group: k.assignmentGroup?.name } : {}),
      })),
      canCancel: !REQUEST_TERMINAL.includes(req.state) && (req.callerId === actor.id || req.openedById === actor.id || agent),
    };
  }

  async cancel(ref: string, actor: AuthUser) {
    const d = await this.getRequest(ref, actor);
    if (!d.canCancel) throw new BadRequestException('This request can no longer be cancelled');
    const ritm = await this.prisma.task.findFirstOrThrow({ where: { parentId: d.id, kind: 'REQUEST_ITEM' } });
    await this.prisma.approval.updateMany({ where: { taskId: ritm.id, state: 'requested' }, data: { state: 'cancelled' } });
    await this.prisma.task.updateMany({ where: { parentId: ritm.id, kind: 'CATALOG_TASK', state: { notIn: ['Closed Complete', 'Closed Incomplete', 'Cancelled'] } }, data: { state: 'Cancelled', closedAt: new Date() } });
    await this.setItemState(ritm.id, 'Cancelled', actor.id);
    return this.getRequest(d.id, actor);
  }

  async activity(ref: string, actor: AuthUser) {
    const d = await this.getRequest(ref, actor);
    const ritm = await this.prisma.task.findFirstOrThrow({ where: { parentId: d.id, kind: 'REQUEST_ITEM' }, select: { id: true } });
    const agent = hasRole(actor, 'AGENT');
    const [comments, audits] = await Promise.all([
      this.prisma.taskComment.findMany({ where: { taskId: d.id, ...(agent ? {} : { kind: 'COMMENT' }) }, include: { author: { select: { id: true, name: true } } } }),
      agent ? this.prisma.auditLog.findMany({ where: { entity: 'Task', entityId: { in: [d.id, ritm.id] } } }) : Promise.resolve([]),
    ]);
    const actors = await this.prisma.user.findMany({ where: { id: { in: audits.map((a) => a.actorId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
    const name = new Map(actors.map((u) => [u.id, u.name]));
    return [
      ...comments.map((c) => ({ type: c.kind === 'WORK_NOTE' ? 'work_note' : 'comment', id: c.id, at: c.createdAt, actor: c.author, body: c.body })),
      ...audits.map((a) => ({ type: 'change', id: a.id, at: a.at, action: a.action, actor: a.actorId ? { id: a.actorId, name: name.get(a.actorId) ?? 'Unknown' } : { id: 'system', name: 'System' }, changes: a.diff })),
    ].sort((x, y) => +new Date(y.at) - +new Date(x.at));
  }

  // ═════════════ fulfillment tasks (agents) ═════════════
  async listTasks(q: PageQuery & { state?: string; assignedToId?: string; open?: string; groupId?: string }, actor: AuthUser) {
    const and: Prisma.TaskWhereInput[] = [this.tasks.scope(actor)];
    if (q.state) and.push({ state: { in: q.state.split(',') } });
    if (q.open === 'true') and.push({ state: { in: ['Open', 'In Progress'] } });
    if (q.assignedToId === 'me') and.push({ assignedToId: actor.id });
    else if (q.assignedToId === 'unassigned') and.push({ assignedToId: null });
    if (q.groupId) and.push({ assignmentGroupId: q.groupId });
    if (q.q) { const c = { contains: q.q, mode: 'insensitive' as const }; and.push({ OR: [{ number: c }, { shortDescription: c }] }); }
    const where: Prisma.TaskWhereInput = { kind: 'CATALOG_TASK', AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.task.findMany({
        where, orderBy: [{ openedAt: 'desc' }, { number: 'desc' }], ...skipTake(q),
        include: { caller: personSel, assignedTo: personSel, assignmentGroup: { select: { id: true, name: true } }, fulfillment: true, parent: { select: { number: true, parent: { select: { number: true } } } } },
      }),
      this.prisma.task.count({ where }),
    ]);
    return paged(rows.map((t) => ({
      id: t.id, number: t.number, shortDescription: t.shortDescription, state: t.state, stage: t.fulfillment?.stage, openedAt: t.openedAt, updatedAt: t.updatedAt,
      requester: t.caller, assignedTo: t.assignedTo, assignmentGroup: t.assignmentGroup, itemNumber: t.parent?.number, requestNumber: t.parent?.parent?.number,
    })), total, q);
  }

  async getTask(ref: string, actor: AuthUser) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(ref);
    const t = await this.prisma.task.findFirst({
      where: { kind: 'CATALOG_TASK', ...(isId ? { id: ref } : { number: ref.toUpperCase() }), AND: [this.tasks.scope(actor)] },
      include: { caller: personSel, assignedTo: personSel, assignmentGroup: { select: { id: true, name: true } }, fulfillment: true },
    });
    if (!t) throw new NotFoundException('Task not found');
    const ritm = await this.prisma.task.findUnique({ where: { id: t.parentId! }, include: { parent: { select: { id: true, number: true } }, requestItem: { include: { catalogItem: { select: { name: true, formSchema: true } } } } } });
    const siblings = await this.prisma.task.findMany({ where: { parentId: t.parentId!, kind: 'CATALOG_TASK' }, include: { fulfillment: true }, orderBy: { number: 'asc' } });
    const transitions = await this.prisma.stateTransition.findMany({ where: { kind: 'CATALOG_TASK', fromState: t.state } });
    return {
      id: t.id, number: t.number, shortDescription: t.shortDescription, description: t.description, state: t.state, stage: t.fulfillment?.stage, version: t.version,
      openedAt: t.openedAt, closedAt: t.closedAt, requester: t.caller, assignedTo: t.assignedTo, assignedToId: t.assignedToId, assignmentGroup: t.assignmentGroup,
      request: { number: ritm?.parent?.number, itemNumber: ritm?.number, state: ritm?.state, item: ritm?.requestItem?.catalogItem.name,
        answers: ritm?.requestItem ? labelled(ritm.requestItem.catalogItem.formSchema as unknown as FormField[], ritm.requestItem.variables as Record<string, unknown>) : [] },
      siblings: siblings.map((s) => ({ number: s.number, shortDescription: s.shortDescription, state: s.state, stage: s.fulfillment?.stage ?? 1 })),
      allowed: transitions.map((x) => x.toState),
    };
  }

  async updateTask(ref: string, dto: { state?: string; assignedToId?: string | null; notes?: string; version?: number }, actor: AuthUser) {
    if (!hasRole(actor, 'AGENT')) throw new ForbiddenException();
    const t = await this.getTask(ref, actor);
    if (dto.version !== undefined && dto.version !== t.version) throw new ConflictException('This task was changed by someone else. Reload and try again.');
    const data: Prisma.TaskUncheckedUpdateInput = {};
    let assignee = dto.assignedToId !== undefined ? dto.assignedToId : t.assignedToId;

    if (dto.state && dto.state !== t.state) {
      const tr = await this.prisma.stateTransition.findUnique({ where: { kind_fromState_toState: { kind: 'CATALOG_TASK', fromState: t.state, toState: dto.state } } });
      if (!tr) throw new BadRequestException(`Cannot move from "${t.state}" to "${dto.state}"`);
      if (ROLE_RANK[actor.role] < ROLE_RANK[tr.minRole]) throw new ForbiddenException();
      if (dto.state === 'Closed Incomplete' && !dto.notes?.trim()) throw new BadRequestException('Please explain why the task could not be completed');
      if (dto.state === 'In Progress' && !assignee) assignee = actor.id;
      data.state = dto.state;
      if (TASK_CLOSED.includes(dto.state)) data.closedAt = new Date();
    } else if (dto.state) {
      throw new BadRequestException('No state change');
    }
    if (assignee) {
      const u = await this.prisma.user.findUnique({ where: { id: assignee }, include: { memberships: true } });
      if (!u?.active || ROLE_RANK[u.role] < ROLE_RANK.AGENT) throw new BadRequestException('Assignee must be an active agent');
      if (t.assignmentGroup && !u.memberships.some((m) => m.groupId === t.assignmentGroup!.id)) throw new BadRequestException('Assignee is not a member of the assignment group');
    }
    if (assignee !== t.assignedToId) data.assignedToId = assignee;
    if (!Object.keys(data).length && !dto.notes) return this.getTask(ref, actor);

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) {
        await tx.task.update({ where: { id: t.id }, data: { ...data, version: { increment: 1 } } });
        await this.audit.record('Task', t.id, dto.state ? 'state_change' : 'update', actor.id, {
          ...(data.state ? { state: { from: t.state, to: data.state } } : {}),
          ...('assignedToId' in data ? { assignedToId: { from: t.assignedToId, to: data.assignedToId } } : {}),
        }, tx);
      }
      if (dto.notes?.trim()) await tx.taskComment.create({ data: { taskId: t.id, authorId: actor.id, kind: 'WORK_NOTE', body: dto.notes.trim() } });
    }, TX_OPT);

    if (data.state && TASK_CLOSED.includes(data.state as string)) {
      const parent = await this.prisma.task.findUnique({ where: { id: t.id }, select: { parentId: true } });
      if (parent?.parentId) await this.advance(parent.parentId, actor.id);
    }
    void this.bus.kick();
    return this.getTask(ref, actor);
  }
}
