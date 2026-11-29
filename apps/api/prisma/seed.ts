import 'dotenv/config';
import { PrismaClient, Role, TaskKind } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { seedAutomation } from './seed-automation';
import { seedCatalog } from './seed-catalog';

const prisma = new PrismaClient();
const DEMO_PASSWORD = 'Passw0rd!';

const GROUPS = [
  { name: 'Service Desk', description: 'First-line support', email: 'servicedesk@example.test' },
  { name: 'Network Operations', description: 'Network and connectivity', email: 'network@example.test' },
  { name: 'Database Team', description: 'DBAs', email: 'dba@example.test' },
  { name: 'Application Support', description: 'Business applications', email: 'apps@example.test' },
  { name: 'Change Advisory Board', description: 'CAB approvers', email: 'cab@example.test' },
];

// email, name, role, department, groups
const USERS: [string, string, Role, string, string[]][] = [
  ['admin@example.test', 'Alex Admin', 'ADMIN', 'IT', ['Service Desk']],
  ['manager@example.test', 'Morgan Manager', 'MANAGER', 'IT', ['Service Desk', 'Change Advisory Board']],
  ['agent.desk@example.test', 'Dana Desk', 'AGENT', 'IT', ['Service Desk']],
  ['agent.net@example.test', 'Nico Network', 'AGENT', 'IT', ['Network Operations']],
  ['agent.db@example.test', 'Dee DBA', 'AGENT', 'IT', ['Database Team']],
  ['agent.app@example.test', 'Avery Apps', 'AGENT', 'IT', ['Application Support']],
  ['user1@example.test', 'Uma User', 'END_USER', 'Finance', []],
  ['user2@example.test', 'Ravi Requester', 'END_USER', 'HR', []],
  ['user3@example.test', 'Lee Employee', 'END_USER', 'Sales', []],
];

// Impact (1 high..3 low) x Urgency (1 high..3 low) -> Priority (1 critical..4 low)
const MATRIX: [number, number, number][] = [
  [1, 1, 1], [1, 2, 2], [1, 3, 3],
  [2, 1, 2], [2, 2, 3], [2, 3, 4],
  [3, 1, 3], [3, 2, 4], [3, 3, 4],
];

const SEQUENCES: [TaskKind, string][] = [
  ['INCIDENT', 'INC'], ['REQUEST', 'REQ'], ['REQUEST_ITEM', 'RITM'],
  ['PROBLEM', 'PRB'], ['CHANGE', 'CHG'], ['CATALOG_TASK', 'SCTASK'], ['CHANGE_TASK', 'CTASK'],
];

// Incident workflow: from, to, minRole, requiredFields
const INCIDENT_FLOW: [string, string, Role, string[]][] = [
  ['New', 'In Progress', 'AGENT', ['assignedToId']],
  ['New', 'On Hold', 'AGENT', ['onHoldReason']],
  ['New', 'Resolved', 'AGENT', ['resolutionCode', 'resolutionNotes']],
  ['New', 'Cancelled', 'AGENT', []],
  ['In Progress', 'On Hold', 'AGENT', ['onHoldReason']],
  ['In Progress', 'Resolved', 'AGENT', ['resolutionCode', 'resolutionNotes']],
  ['In Progress', 'Cancelled', 'AGENT', []],
  ['On Hold', 'In Progress', 'AGENT', []],
  ['On Hold', 'Resolved', 'AGENT', ['resolutionCode', 'resolutionNotes']],
  ['Resolved', 'Closed', 'AGENT', []],
  ['Resolved', 'In Progress', 'AGENT', []], // reopen
];

// short, description, category, impact, urgency, group, assignee email|null, state, callerEmail, ageDays
type Demo = [string, string, string, number, number, string, string | null, string, string, number];
const DEMO_INCIDENTS: Demo[] = [
  ['Cannot connect to VPN from home', 'VPN client times out at "Authenticating". Started this morning.', 'Network', 2, 1, 'Network Operations', 'agent.net@example.test', 'In Progress', 'user1@example.test', 1],
  ['Outlook keeps asking for password', 'Prompt appears every few minutes on laptop and phone.', 'Email', 3, 2, 'Service Desk', null, 'New', 'user2@example.test', 0],
  ['Payroll application returns 500 error', 'Finance cannot run the monthly payroll batch.', 'Software', 1, 1, 'Application Support', 'agent.app@example.test', 'In Progress', 'user1@example.test', 0],
  ['Replacement laptop charger needed', 'Charger frayed and sparking. Please advise.', 'Hardware', 3, 3, 'Service Desk', 'agent.desk@example.test', 'On Hold', 'user3@example.test', 4],
  ['Reporting database slow after 5pm', 'Queries on the reporting replica take 10x longer in the evening.', 'Database', 2, 2, 'Database Team', 'agent.db@example.test', 'In Progress', 'user2@example.test', 3],
  ['Locked out of HR portal', 'Account locked after password change.', 'Access & Accounts', 3, 2, 'Service Desk', 'agent.desk@example.test', 'Resolved', 'user2@example.test', 6],
  ['Wi-Fi drops in meeting room 4B', 'Video calls disconnect every ~10 minutes.', 'Network', 2, 2, 'Network Operations', null, 'New', 'user3@example.test', 2],
  ['Shared drive missing for Sales team', 'S: drive not mapped since the weekend.', 'Access & Accounts', 2, 1, 'Service Desk', 'agent.desk@example.test', 'Resolved', 'user3@example.test', 9],
  ['Printer on floor 3 jams constantly', 'Paper jam error on every second print job.', 'Hardware', 3, 3, 'Service Desk', null, 'New', 'user1@example.test', 5],
  ['CRM search returns no results', 'Searching for any account returns an empty list.', 'Software', 2, 2, 'Application Support', 'agent.app@example.test', 'On Hold', 'user3@example.test', 7],
  ['Request to increase mailbox quota', 'Mailbox at 98%, cannot receive attachments.', 'Email', 3, 3, 'Service Desk', 'agent.desk@example.test', 'Closed', 'user1@example.test', 12],
  ['Monitor flickering on docking station', 'Flickers when docked, fine on laptop screen.', 'Hardware', 3, 3, 'Service Desk', null, 'Cancelled', 'user2@example.test', 10],
];

async function seedDemoIncidents(groupIds: Record<string, string>) {
  if ((await prisma.task.count({ where: { kind: 'INCIDENT' } })) > 0) return;
  const users = Object.fromEntries((await prisma.user.findMany()).map((u) => [u.email, u]));
  const matrix = new Map((await prisma.priorityMatrix.findMany()).map((m) => [`${m.impact}:${m.urgency}`, m.priority]));
  let n = 0;
  // oldest first so numbers increase with age
  for (const d of [...DEMO_INCIDENTS].sort((a, b) => b[9] - a[9])) {
    const [shortDescription, description, category, impact, urgency, group, assignee, state, caller, ageDays] = d;
    const openedAt = new Date(Date.now() - ageDays * 86400_000 - Math.random() * 3600_000 * 5);
    const resolved = ['Resolved', 'Closed'].includes(state);
    n++;
    const t = await prisma.task.create({
      data: {
        kind: 'INCIDENT', number: `INC${String(n).padStart(7, '0')}`, shortDescription, description, category, state,
        impact, urgency, priority: matrix.get(`${impact}:${urgency}`) ?? 4,
        callerId: users[caller].id, openedById: users[caller].id,
        assignedToId: assignee ? users[assignee].id : null, assignmentGroupId: groupIds[group],
        openedAt, createdAt: openedAt,
        resolvedAt: resolved ? new Date(openedAt.getTime() + 3600_000 * 6) : null,
        closedAt: state === 'Closed' ? new Date(openedAt.getTime() + 3600_000 * 30) : null,
        onHoldReason: state === 'On Hold' ? 'Waiting for caller / vendor' : null,
        incident: { create: { contactType: 'self-service', ...(resolved ? { resolutionCode: 'Solved Remotely', resolutionNotes: 'Fixed remotely; confirmed with caller.' } : {}) } },
      },
    });
    await prisma.auditLog.create({ data: { entity: 'Task', entityId: t.id, action: 'create', actorId: users[caller].id, at: openedAt, diff: { number: { from: null, to: t.number }, state: { from: null, to: state } } } });
    await prisma.taskComment.create({ data: { taskId: t.id, authorId: users[caller].id, kind: 'COMMENT', body: description, createdAt: openedAt } });
    if (assignee) {
      await prisma.taskComment.create({ data: { taskId: t.id, authorId: users[assignee].id, kind: 'WORK_NOTE', body: 'Picked this up and starting triage.', createdAt: new Date(openedAt.getTime() + 900_000) } });
    }
  }
  await prisma.sequence.update({ where: { kind: 'INCIDENT' }, data: { lastValue: n } });
  console.log(`Seeded ${n} demo incidents`);
}

async function main() {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  const groupIds: Record<string, string> = {};
  for (const g of GROUPS) {
    const row = await prisma.group.upsert({ where: { name: g.name }, create: g, update: g });
    groupIds[g.name] = row.id;
  }

  for (const [email, name, role, department, groups] of USERS) {
    const u = await prisma.user.upsert({
      where: { email },
      create: { email, name, role, department, passwordHash: hash },
      update: { name, role, department },
    });
    for (const g of groups) {
      await prisma.groupMember.upsert({
        where: { groupId_userId: { groupId: groupIds[g], userId: u.id } },
        create: { groupId: groupIds[g], userId: u.id },
        update: {},
      });
    }
  }
  const mgr = await prisma.user.findUnique({ where: { email: 'manager@example.test' } });
  await prisma.group.update({ where: { name: 'Service Desk' }, data: { managerId: mgr!.id } });

  for (const [impact, urgency, priority] of MATRIX) {
    await prisma.priorityMatrix.upsert({
      where: { impact_urgency: { impact, urgency } },
      create: { impact, urgency, priority },
      update: { priority },
    });
  }

  for (const [kind, prefix] of SEQUENCES) {
    await prisma.sequence.upsert({ where: { kind }, create: { kind, prefix }, update: { prefix } });
  }

  for (const [fromState, toState, minRole, requiredFields] of INCIDENT_FLOW) {
    await prisma.stateTransition.upsert({
      where: { kind_fromState_toState: { kind: 'INCIDENT', fromState, toState } },
      create: { kind: 'INCIDENT', fromState, toState, minRole, requiredFields },
      update: { minRole, requiredFields },
    });
  }

  await seedAutomation(prisma);
  await seedCatalog(prisma);
  await seedDemoIncidents(groupIds);

  console.log(`Seeded ${GROUPS.length} groups, ${USERS.length} users (password: ${DEMO_PASSWORD})`);
}

main().finally(() => prisma.$disconnect());
