/**
 * Removes what the UI tests created, so a shared/long-lived database stays clean. Everything the tests
 * create belongs to the reserved test user (user3) or has a "PW " title. Skipped for remote runs
 * (no DATABASE_URL), e.g. the read-only production smoke test.
 */
export default async function globalTeardown() {
  if (!process.env.DATABASE_URL || process.env.BASE_URL) return;
  // Loaded only when needed: read-only runs against a remote site (the production monitor, the post-deploy check) have no generated client.
  const { PrismaClient } = await import('@prisma/client');
  const since = new Date(Date.now() - 60 * 60_000); // only what this run could have made
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { email: 'user3@example.test' } });
    const roots = await prisma.task.findMany({
      where: { createdAt: { gte: since }, OR: [{ shortDescription: { startsWith: 'PW ' } }, ...(user ? [{ callerId: user.id, kind: { in: ['REQUEST' as const, 'INCIDENT' as const] } }] : [])] },
      select: { id: true },
    });
    const ritms = await prisma.task.findMany({ where: { parentId: { in: roots.map((r) => r.id) } }, select: { id: true } });
    const leaves = await prisma.task.findMany({ where: { parentId: { in: ritms.map((r) => r.id) } }, select: { id: true } });
    const ids = [...roots, ...ritms, ...leaves].map((t) => t.id);
    await prisma.notification.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.ruleExecution.deleteMany({ where: { taskId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { entity: 'Task', entityId: { in: ids } } });
    await prisma.task.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { OR: [{ email: { startsWith: 'pw-mfa-' } }, { email: { startsWith: 'pw-sec-' } }, { email: { startsWith: 'pw-adm-' } }] } }); // users created by the MFA / account-security specs
    console.log(`teardown: removed ${ids.length} test records`);
  } finally {
    await prisma.$disconnect();
  }
}
