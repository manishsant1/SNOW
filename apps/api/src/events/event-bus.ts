import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { counter } from '../telemetry/telemetry';

export interface DomainEvent<P = any> {
  id: string;
  type: string;
  payload: P;
  createdAt: Date;
}
export type Handler = (e: DomainEvent) => Promise<void>;

const eventFailures = counter('itsm.outbox.handler_failures', 'Event handler failures (retried)');
const MAX_ATTEMPTS = 5;
const RECLAIM_AFTER_MS = 60_000;

/**
 * Transactional-outbox event bus.
 *  - `enqueue(tx, ...)` writes the event in the SAME transaction as the data change, so an event
 *    exists if and only if the change committed.
 *  - A dispatcher claims unprocessed rows (atomically, safe with several API instances), runs the
 *    registered handlers, and retries failures up to MAX_ATTEMPTS (at-least-once delivery).
 *  - Handlers must therefore be idempotent.
 */
@Injectable()
export class EventBus implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('EventBus');
  private handlers = new Map<string, Handler[]>();
  private timer?: NodeJS.Timeout;
  private running = false;
  private again = false;

  constructor(private prisma: PrismaService) {}

  on(type: string, handler: Handler) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }

  enqueue(tx: Prisma.TransactionClient, type: string, payload: object) {
    return tx.outboxEvent.create({ data: { type, payload: payload as Prisma.InputJsonValue } });
  }

  /** Enqueue outside any transaction (used by background jobs) and kick the dispatcher. */
  async publish(type: string, payload: object) {
    await this.prisma.outboxEvent.create({ data: { type, payload: payload as Prisma.InputJsonValue } });
    this.kick();
  }

  onModuleInit() {
    this.timer = setInterval(() => this.kick(), 5_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Request a dispatch pass; passes never overlap within this process. */
  kick(): Promise<void> {
    if (this.running) { this.again = true; return Promise.resolve(); }
    this.running = true;
    return this.drain().finally(() => {
      this.running = false;
      if (this.again) { this.again = false; void this.kick(); }
    });
  }

  /** Test helper: wait until the outbox is empty. */
  async flush(timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await this.kick();
      const pending = await this.prisma.outboxEvent.count({ where: { processedAt: null, attempts: { lt: MAX_ATTEMPTS } } });
      if (!pending && !this.running) return;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('Outbox did not drain in time');
  }

  private async drain() {
    try {
      for (let i = 0; i < 200; i++) {
        const stale = new Date(Date.now() - RECLAIM_AFTER_MS);
        const next = await this.prisma.outboxEvent.findFirst({
          where: { processedAt: null, attempts: { lt: MAX_ATTEMPTS }, OR: [{ claimedAt: null }, { claimedAt: { lt: stale } }] },
          orderBy: { createdAt: 'asc' },
        });
        if (!next) return;
        const claimed = await this.prisma.outboxEvent.updateMany({
          where: { id: next.id, processedAt: null, OR: [{ claimedAt: null }, { claimedAt: { lt: stale } }] },
          data: { claimedAt: new Date(), attempts: { increment: 1 } },
        });
        if (!claimed.count) continue; // another instance won
        const ev: DomainEvent = { id: next.id, type: next.type, payload: next.payload, createdAt: next.createdAt };
        try {
          for (const h of this.handlers.get(next.type) ?? []) await h(ev);
          await this.prisma.outboxEvent.update({ where: { id: next.id }, data: { processedAt: new Date(), lastError: null } });
        } catch (e: any) {
          eventFailures.add(1, { type: next.type });
          this.log.error(`${next.type} ${next.id} failed: ${e.message}`);
          await this.prisma.outboxEvent.update({ where: { id: next.id }, data: { claimedAt: null, lastError: String(e.message).slice(0, 500) } });
        }
      }
    } catch (e: any) {
      this.log.error(`drain failed: ${e.message}`);
    }
  }
}

@Global()
@Module({ providers: [EventBus], exports: [EventBus] })
export class EventsModule {}
