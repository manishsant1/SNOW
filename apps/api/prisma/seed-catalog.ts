import { PrismaClient } from '@prisma/client';

const f = (field: string, op: string, value?: unknown) => ({ field, op, ...(value !== undefined ? { value } : {}) });

const CATEGORIES: [string, string, string, number][] = [
  ['Hardware', 'Laptops, phones and accessories', '💻', 10],
  ['Software & Access', 'Applications, licences and permissions', '🔑', 20],
  ['People', 'Joiners, movers and leavers', '👥', 30],
];

interface Item { category: string; name: string; short: string; description: string; icon: string; form: object[]; approvals: object[]; tasks: object[] }

const ITEMS: Item[] = [
  {
    category: 'Hardware', name: 'New laptop', icon: '💻',
    short: 'Order a laptop for yourself or a new starter',
    description: 'Standard builds are approved by your manager. Developer builds also need a security review.',
    form: [
      { key: 'model', label: 'Laptop model', type: 'select', required: true, options: ['Standard (14")', 'Standard (16")', 'Developer workstation'], help: 'Developer workstations need an extra security review.' },
      { key: 'dock', label: 'I also need a docking station', type: 'checkbox' },
      { key: 'dockType', label: 'Docking station type', type: 'select', required: true, options: ['USB-C', 'Thunderbolt'], visibleWhen: f('dock', 'eq', true) },
      { key: 'needBy', label: 'Needed by', type: 'date' },
      { key: 'justification', label: 'Business justification', type: 'textarea', required: true, maxLength: 500, placeholder: 'Why do you need it?' },
    ],
    approvals: [
      { name: 'Manager approval', type: 'requester_manager', fallbackGroup: 'Service Desk' },
      { name: 'Security review', type: 'group', group: 'Application Support', when: f('model', 'eq', 'Developer workstation') },
    ],
    tasks: [
      { name: 'Order {{variables.model}} for {{requester.name}}', description: 'Raise the purchase order.', group: 'Service Desk', stage: 1 },
      { name: 'Image and configure the laptop', description: 'Deploy the standard image. Dock: {{variables.dockType}}', group: 'Service Desk', stage: 2 },
      { name: 'Hand over device to {{requester.name}}', group: 'Service Desk', stage: 3 },
    ],
  },
  {
    category: 'Software & Access', name: 'Software installation', icon: '📦',
    short: 'Request an application to be installed',
    description: 'Licensed software needs budget approval. Free tools are approved by your manager only.',
    form: [
      { key: 'software', label: 'Software', type: 'select', required: true, options: ['Microsoft Visio', 'Adobe Creative Cloud', 'Figma', 'Docker Desktop', 'Slack'] },
      { key: 'seats', label: 'Number of licences', type: 'number', required: true, min: 1, max: 50, default: 1 },
      { key: 'reason', label: 'Why do you need it?', type: 'textarea', required: true },
    ],
    approvals: [
      { name: 'Manager approval', type: 'requester_manager', fallbackGroup: 'Service Desk' },
      { name: 'Licence budget approval', type: 'group', group: 'Change Advisory Board', when: { field: 'software', op: 'in', value: ['Microsoft Visio', 'Adobe Creative Cloud'] } },
    ],
    tasks: [{ name: 'Install {{variables.software}} for {{requester.name}} ({{variables.seats}} seat(s))', group: 'Service Desk', stage: 1 }],
  },
  {
    category: 'Software & Access', name: 'VPN access', icon: '🔒',
    short: 'Remote access to the corporate network',
    description: 'Approved automatically for existing staff; a service desk agent sets it up.',
    form: [
      { key: 'device', label: 'Device type', type: 'select', required: true, options: ['Company laptop', 'Personal laptop', 'Mobile'] },
      { key: 'until', label: 'Access needed until', type: 'date', help: 'Leave blank for permanent access.' },
    ],
    approvals: [],
    tasks: [
      { name: 'Create VPN profile for {{requester.name}}', group: 'Network Operations', stage: 1 },
      { name: 'Confirm access with {{requester.name}}', group: 'Service Desk', stage: 2 },
    ],
  },
  {
    category: 'Software & Access', name: 'Database access', icon: '🗄️',
    short: 'Read or write access to a database',
    description: 'Production write access requires manager and DBA approval.',
    form: [
      { key: 'database', label: 'Database', type: 'select', required: true, options: ['Reporting replica', 'CRM', 'Payroll', 'Data warehouse'] },
      { key: 'level', label: 'Access level', type: 'select', required: true, options: ['Read only', 'Read / write'] },
      { key: 'ticketRef', label: 'Related ticket or project', type: 'text', pattern: '^[A-Z]{2,10}-?\\d{1,7}$', placeholder: 'e.g. INC0000012' },
    ],
    approvals: [
      { name: 'Manager approval', type: 'requester_manager', fallbackGroup: 'Service Desk' },
      { name: 'DBA approval', type: 'group', group: 'Database Team', when: f('level', 'eq', 'Read / write') },
    ],
    tasks: [{ name: 'Grant {{variables.level}} on {{variables.database}} to {{requester.email}}', group: 'Database Team', stage: 1 }],
  },
  {
    category: 'People', name: 'New starter onboarding', icon: '🎉',
    short: 'Set everything up for a new colleague',
    description: 'Accounts first, then equipment and training, in that order.',
    form: [
      { key: 'fullName', label: "New starter's full name", type: 'text', required: true },
      { key: 'startDate', label: 'Start date', type: 'date', required: true },
      { key: 'department', label: 'Department', type: 'select', required: true, options: ['Finance', 'HR', 'Sales', 'Engineering', 'Operations'] },
      { key: 'needsPhone', label: 'Needs a company mobile phone', type: 'checkbox' },
      { key: 'apps', label: 'Applications', type: 'multiselect', options: ['Email & calendar', 'CRM', 'Payroll', 'Code repository'] },
    ],
    approvals: [{ name: 'Manager approval', type: 'requester_manager', fallbackGroup: 'Service Desk' }],
    tasks: [
      { name: 'Create accounts for {{variables.fullName}}', description: 'Applications: {{variables.apps}}', group: 'Service Desk', stage: 1 },
      { name: 'Prepare laptop for {{variables.fullName}}', group: 'Service Desk', stage: 2 },
      { name: 'Network and badge access for {{variables.fullName}}', group: 'Network Operations', stage: 2 },
      { name: 'Day-one walkthrough for {{variables.fullName}}', group: 'Service Desk', stage: 3 },
    ],
  },
];

const CATALOG_TASK_FLOW: [string, string][] = [
  ['Open', 'In Progress'], ['Open', 'Closed Complete'], ['Open', 'Closed Incomplete'],
  ['In Progress', 'Open'], ['In Progress', 'Closed Complete'], ['In Progress', 'Closed Incomplete'],
];

export async function seedCatalog(prisma: PrismaClient) {
  // Managers: end users report to the manager; the manager reports to the admin.
  const byEmail = Object.fromEntries((await prisma.user.findMany()).map((u) => [u.email, u]));
  for (const e of ['user1@example.test', 'user2@example.test', 'user3@example.test']) {
    await prisma.user.update({ where: { email: e }, data: { managerId: byEmail['manager@example.test'].id } });
  }
  await prisma.user.update({ where: { email: 'manager@example.test' }, data: { managerId: byEmail['admin@example.test'].id } });

  for (const [from, to] of CATALOG_TASK_FLOW) {
    await prisma.stateTransition.upsert({
      where: { kind_fromState_toState: { kind: 'CATALOG_TASK', fromState: from, toState: to } },
      create: { kind: 'CATALOG_TASK', fromState: from, toState: to, minRole: 'AGENT', requiredFields: [] },
      update: {},
    });
  }

  const cat: Record<string, string> = {};
  for (const [name, description, icon, order] of CATEGORIES) {
    cat[name] = (await prisma.catalogCategory.upsert({ where: { name }, create: { name, description, icon, order }, update: {} })).id;
  }
  for (const i of ITEMS) {
    const data = {
      categoryId: cat[i.category], name: i.name, shortDescription: i.short, description: i.description, icon: i.icon,
      formSchema: i.form as any, approvalPolicy: { steps: i.approvals } as any, fulfillmentTemplate: { tasks: i.tasks } as any,
    };
    await prisma.catalogItem.upsert({ where: { name: i.name }, create: data, update: {} }); // keep admin edits
  }

  // Notification templates for the request lifecycle
  const T: [string, string, string, string][] = [
    ['approval.requested', 'Approval needed: {{task.number}} {{item.name}}', '{{requester.name}} requests {{item.name}} ({{approval.stepName}})',
      'Hi {{recipient.name}},\n\n{{requester.name}} has requested "{{item.name}}" ({{task.number}}) and your approval is needed for step "{{approval.stepName}}".\n\n{{details}}\n\nReview it here: {{link.approvals}}'],
    ['request.approved', '{{task.number}} approved', 'Your request for {{item.name}} was approved and is being fulfilled.',
      'Hi {{recipient.name}},\n\nYour request {{task.number}} ({{item.name}}) has been approved and work has started.\n\n{{link.portal}}'],
    ['request.rejected', '{{task.number}} was not approved', 'Your request for {{item.name}} was rejected: {{approval.comments}}',
      'Hi {{recipient.name}},\n\nYour request {{task.number}} ({{item.name}}) was rejected at "{{approval.stepName}}".\n\nReason: {{approval.comments}}\n\n{{link.portal}}'],
    ['request.fulfilled', '{{task.number}} is complete', 'Your request for {{item.name}} has been fulfilled.',
      'Hi {{recipient.name}},\n\nYour request {{task.number}} ({{item.name}}) has been fulfilled.\n\n{{link.portal}}'],
    ['request.incomplete', '{{task.number}} could not be completed', 'We could not complete your request for {{item.name}}.',
      'Hi {{recipient.name}},\n\nWe were unable to complete your request {{task.number}} ({{item.name}}). A member of the team will be in touch.\n\n{{link.portal}}'],
    ['catalog_task.assigned', 'New task {{ctask.number}}: {{ctask.shortDescription}}', '{{ctask.shortDescription}} (for {{requester.name}}, {{task.number}})',
      'A fulfillment task is ready to work on.\n\n{{ctask.number}}: {{ctask.shortDescription}}\n{{ctask.description}}\n\nRequest {{task.number}} for {{requester.name}}\n\n{{link.task}}'],
  ];
  for (const [key, subject, inApp, email] of T) {
    for (const [channel, body] of [['IN_APP', inApp], ['EMAIL', email]] as const) {
      await prisma.notificationTemplate.upsert({ where: { key_channel: { key, channel } }, create: { key, channel, subject, body }, update: {} });
    }
  }
  console.log(`Seeded catalog: ${ITEMS.length} items, ${CATEGORIES.length} categories`);
}
