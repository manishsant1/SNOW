import { Global, Injectable, Module } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Rec = Record<string, unknown>;

/** Field-level diff of two plain objects. Never records secrets. */
export function diffObjects(before: Rec | null, after: Rec | null) {
  const hidden = new Set(['passwordHash', 'tokenHash']);
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of keys) {
    if (hidden.has(k) || k === 'updatedAt') continue;
    const a = before?.[k];
    const b = after?.[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = { from: a ?? null, to: b ?? null };
  }
  return out;
}

@Injectable()
export class AuditService {
  constructor(private prisma: PrismaService) {}

  record(entity: string, entityId: string, action: string, actorId: string | null, diff?: object, tx?: Prisma.TransactionClient) {
    return (tx ?? this.prisma).auditLog.create({
      data: { entity, entityId, action, actorId, diff: (diff ?? undefined) as any },
    });
  }

  forEntity(entity: string, entityId: string) {
    return this.prisma.auditLog.findMany({ where: { entity, entityId }, orderBy: { at: 'desc' } });
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
