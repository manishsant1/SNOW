import { Channel, PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';

const TERMINAL = ['Resolved', 'Closed', 'Cancelled'];

// key, subject, in-app body, email body
const TEMPLATES: [string, string, string, string][] = [
  ['incident.created', '{{task.number}} received', 'We received your incident: {{task.shortDescription}}',
    'Hi {{recipient.name}},\n\nWe received your incident {{task.number}}: {{task.shortDescription}}.\nA member of our team will pick it up shortly.\n\nTrack it here: {{link.portal}}'],
  ['incident.assigned', '{{task.number}} assigned to you', '{{task.shortDescription}} (P{{task.priority}} {{task.priorityLabel}})',
    'Hi {{recipient.name}},\n\n{{task.number}} has been assigned to you.\n\n{{task.shortDescription}}\nPriority: P{{task.priority}} {{task.priorityLabel}}\nCaller: {{task.caller.name}}\n\nOpen it: {{link.workspace}}'],
  ['incident.resolved', '{{task.number}} resolved', 'Resolved: {{task.resolutionNotes}}. Please confirm or reopen.',
    'Hi {{recipient.name}},\n\nYour incident {{task.number}} ({{task.shortDescription}}) was marked resolved.\n\nResolution: {{task.resolutionCode}}\n{{task.resolutionNotes}}\n\nIf it is fixed you can close it; if not, reopen it here: {{link.portal}}'],
  ['incident.on_hold', '{{task.number}} is on hold', 'On hold: {{task.onHoldReason}}',
    'Hi {{recipient.name}},\n\n{{task.number}} is on hold.\nReason: {{task.onHoldReason}}\n\n{{link.portal}}'],
  ['incident.agent_replied', 'New reply on {{task.number}}', '{{actor.name}}: {{comment.body}}',
    'Hi {{recipient.name}},\n\n{{actor.name}} replied on {{task.number}}:\n\n{{comment.body}}\n\n{{link.portal}}'],
  ['incident.customer_replied', '{{task.number}}: caller replied', '{{actor.name}}: {{comment.body}}',
    '{{actor.name}} replied on {{task.number}}:\n\n{{comment.body}}\n\n{{link.workspace}}'],
  ['incident.critical', 'P1 raised: {{task.number}}', 'Critical incident: {{task.shortDescription}}',
    'A critical (P1) incident was raised.\n\n{{task.number}}: {{task.shortDescription}}\nGroup: {{group.name}}\n\n{{link.workspace}}'],
  ['incident.escalated', 'Escalated: {{task.number}}', '{{task.number}} escalated after SLA breach ({{sla.name}})',
    '{{task.number}} was escalated automatically because the SLA "{{sla.name}}" was breached.\n\n{{task.shortDescription}}\nPriority now: P{{task.priority}}\n\n{{link.workspace}}'],
  ['sla.warning', 'SLA warning: {{task.number}}', '"{{sla.name}}" is about to breach on {{task.number}}',
    'The SLA "{{sla.name}}" ({{sla.targetMinutes}} min) is close to breaching on {{task.number}}: {{task.shortDescription}}.\n\n{{link.workspace}}'],
  ['sla.breached', 'SLA BREACHED: {{task.number}}', '"{{sla.name}}" breached on {{task.number}}',
    'The SLA "{{sla.name}}" ({{sla.targetMinutes}} min) has been breached on {{task.number}}: {{task.shortDescription}}.\n\n{{link.workspace}}'],
];

type Cond = Record<string, unknown>;
const f = (field: string, op: string, value?: unknown): Cond => ({ field, op, ...(value !== undefined ? { value } : {}) });

// name, description, trigger, order, conditions, actions
const RULES: [string, string, string, number, Cond, object[]][] = [
  ['Route Network incidents', 'Category Network goes to Network Operations', 'task.created', 10, f('category', 'eq', 'Network'), [{ type: 'assign_group', group: 'Network Operations' }]],
  ['Route Database incidents', 'Category Database goes to the Database Team', 'task.created', 11, f('category', 'eq', 'Database'), [{ type: 'assign_group', group: 'Database Team' }]],
  ['Route Software incidents', 'Category Software goes to Application Support', 'task.created', 12, f('category', 'eq', 'Software'), [{ type: 'assign_group', group: 'Application Support' }]],
  ['P1: auto-assign least loaded agent', 'Critical incidents are given to the least busy agent in the group', 'task.created', 20, f('priority', 'eq', 1), [{ type: 'assign_least_loaded' }]],
  ['P1: alert managers', 'Tell every manager about a new critical incident', 'task.created', 21, f('priority', 'eq', 1), [{ type: 'notify', template: 'incident.critical', to: ['managers'] }]],
  ['Confirm receipt to caller', 'Send the caller a confirmation', 'task.created', 30, {}, [{ type: 'notify', template: 'incident.created', to: ['caller'], includeActor: true }]],
  ['Notify assignee (on create)', 'Created already assigned', 'task.created', 31, f('assignedToId', 'not_empty'), [{ type: 'notify', template: 'incident.assigned', to: ['assignee'] }]],
  ['Notify new assignee', 'Whenever the assignee changes', 'task.updated', 31, { all: [f('assignedToId', 'changed'), f('assignedToId', 'not_empty')] }, [{ type: 'notify', template: 'incident.assigned', to: ['assignee'] }]],
  ['Tell caller it is resolved', 'Resolution notice', 'task.state_changed', 32, f('event.to', 'eq', 'Resolved'), [{ type: 'notify', template: 'incident.resolved', to: ['caller'] }]],
  ['Tell caller it is on hold', 'On-hold notice', 'task.state_changed', 33, f('event.to', 'eq', 'On Hold'), [{ type: 'notify', template: 'incident.on_hold', to: ['caller'] }]],
  ['Notify caller of agent reply', 'Customer-visible comments by staff', 'task.commented', 34, { all: [f('event.commentKind', 'eq', 'COMMENT'), f('event.byCaller', 'eq', false)] }, [{ type: 'notify', template: 'incident.agent_replied', to: ['caller'] }]],
  ['Notify agents of caller reply', 'Comments from the caller', 'task.commented', 35, { all: [f('event.commentKind', 'eq', 'COMMENT'), f('event.byCaller', 'eq', true)] }, [{ type: 'notify', template: 'incident.customer_replied', to: ['assignee_or_group'] }]],
  ['SLA warning', 'Warn the assignee and group manager', 'sla.warning', 40, {}, [{ type: 'notify', template: 'sla.warning', to: ['assignee_or_group', 'group_manager'] }]],
  ['SLA breached', 'Alert the assignee and group manager', 'sla.breached', 41, {}, [{ type: 'notify', template: 'sla.breached', to: ['assignee_or_group', 'group_manager'] }]],
  ['Escalate breached P1/P2 resolution', 'Raise priority, add a note and alert managers', 'sla.breached', 42,
    { all: [f('sla.type', 'eq', 'RESOLUTION'), f('priority', 'in', [1, 2])] },
    [{ type: 'escalate', raisePriority: true, note: 'Escalated automatically: SLA "{{sla.name}}" breached.', notify: ['managers'], template: 'incident.escalated' }]],
];

export async function seedAutomation(prisma: PrismaClient) {
  // System user: author of automated work notes. Cannot log in (inactive, random password).
  await prisma.user.upsert({
    where: { email: 'system@itsm.local' },
    create: { email: 'system@itsm.local', name: 'System', role: 'AGENT', active: false, passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), 10) },
    update: {},
  });

  const sched = await prisma.schedule.upsert({
    where: { name: 'Business hours' },
    create: { name: 'Business hours', timezone: 'UTC', windows: [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }] },
    update: {},
  });

  const respondStop = ['In Progress', 'On Hold', ...TERMINAL];
  const defs: [string, string, number[], number, string | null, string[], string[]][] = [
    // name, type, priorities, minutes, schedule, pause, stop
    ['P1 Response (15m)', 'RESPONSE', [1], 15, null, [], respondStop],
    ['P2 Response (1h)', 'RESPONSE', [2], 60, null, [], respondStop],
    ['P1 Resolution (4h)', 'RESOLUTION', [1], 240, null, ['On Hold'], TERMINAL],
    ['P2 Resolution (8h)', 'RESOLUTION', [2], 480, null, ['On Hold'], TERMINAL],
    ['P3 Resolution (1 business day)', 'RESOLUTION', [3], 600, sched.id, ['On Hold'], TERMINAL],
    ['P4 Resolution (3 business days)', 'RESOLUTION', [4], 1800, sched.id, ['On Hold'], TERMINAL],
  ];
  for (const [name, type, priority, targetMinutes, scheduleId, pauseStates, stopStates] of defs) {
    const data = { name, type, kind: 'INCIDENT' as const, condition: { priority }, targetMinutes, scheduleId, pauseStates, stopStates, warnPct: 75 };
    await prisma.slaDefinition.upsert({ where: { name }, create: data, update: { type, condition: data.condition, pauseStates, stopStates } });
  }

  for (const [key, subject, inApp, email] of TEMPLATES) {
    for (const [channel, body] of [['IN_APP', inApp], ['EMAIL', email]] as [Channel, string][]) {
      await prisma.notificationTemplate.upsert({
        where: { key_channel: { key, channel } },
        create: { key, channel, subject, body },
        update: {}, // keep admin edits
      });
    }
  }

  for (const [name, description, triggerEvent, order, conditions, actions] of RULES) {
    await prisma.rule.upsert({
      where: { name },
      create: { name, description, triggerEvent, kind: 'INCIDENT', order, conditions: conditions as any, actions: actions as any },
      update: {}, // keep admin edits
    });
  }
  console.log(`Seeded automation: ${defs.length} SLA definitions, ${TEMPLATES.length} templates, ${RULES.length} rules`);
}
