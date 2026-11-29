/**
 * Creates (or, with --reset, re-arms) a real administrator, for sites where the demo accounts are switched off.
 *
 *   OWNER_EMAIL=you@yourcompany.com OWNER_NAME="Your Name" npx ts-node prisma/create-owner.ts [--reset]
 *
 * Prints a random temporary password ONCE. The account must change it at first sign-in (and, where MFA_REQUIRED_ROLES
 * includes ADMIN, enrol an authenticator app). Nothing is stored in plain text.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { generatePassword } from '../src/auth/password';

const prisma = new PrismaClient();

async function main() {
  const email = (process.env.OWNER_EMAIL ?? '').trim().toLowerCase();
  const name = (process.env.OWNER_NAME ?? 'Site Owner').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Set OWNER_EMAIL to the email address the administrator will sign in with.');
  if (email.endsWith('@example.test')) throw new Error('Use a real address: @example.test is reserved for demo accounts, which production refuses.');

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && !process.argv.includes('--reset')) throw new Error(`${email} already exists. Pass --reset to issue a new temporary password.`);

  const temporaryPassword = generatePassword();
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);
  const data = { passwordHash, role: 'ADMIN' as const, active: true, mustChangePassword: true, passwordChangedAt: new Date(), loginFailures: 0, loginLockedUntil: null };
  const user = existing
    ? await prisma.user.update({ where: { email }, data: { ...data, tokenVersion: { increment: 1 } } }) // signs out any old sessions
    : await prisma.user.create({ data: { email, name, department: 'IT', ...data } });
  // Make sure the admin can see every queue: member of the Service Desk group, like the other seeded staff.
  const desk = await prisma.group.findUnique({ where: { name: 'Service Desk' } });
  if (desk) await prisma.groupMember.upsert({ where: { groupId_userId: { groupId: desk.id, userId: user.id } }, create: { groupId: desk.id, userId: user.id }, update: {} });
  await prisma.auditLog.create({ data: { entity: 'User', entityId: user.id, action: existing ? 'owner_reset' : 'owner_created', actorId: null } });

  console.log(`\nAdministrator ready: ${email}\nTemporary password (shown once): ${temporaryPassword}\nThey must choose their own password at first sign-in.\n`);
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
