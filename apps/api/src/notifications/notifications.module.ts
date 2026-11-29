import { Body, Controller, Get, Injectable, Logger, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Channel } from '@prisma/client';
import { IsOptional, IsString, Length } from 'class-validator';
import { AuthUser, CurrentUser, MinRole } from '../common/auth.decorators';
import { paged, PageQuery, skipTake } from '../common/pagination';
import { PrismaService } from '../prisma/prisma.service';
import { counter } from '../telemetry/telemetry';
import { render } from './render';

const sent = counter('itsm.notifications.sent', 'Notifications delivered');

/** Email transport. The stub only logs; swap this class for SMTP/SES without touching callers. */
@Injectable()
export class EmailSender {
  private log = new Logger('Email');
  async send(to: string, subject: string, body: string): Promise<void> {
    this.log.log(`(stub) to=${to} subject="${subject}" (${body.length} chars)`);
  }
}

@Injectable()
export class NotificationsService {
  private log = new Logger('Notifications');
  constructor(private prisma: PrismaService, private email: EmailSender) {}

  /**
   * Render every channel's template for `key` and deliver to each user.
   * In-app rows are stored for the bell; email rows are handed to the sender and kept as an outbox.
   */
  async send(userIds: string[], key: string, ctx: Record<string, any>, task?: { id: string; number: string }) {
    if (!userIds.length) return 0;
    const [templates, users] = await Promise.all([
      this.prisma.notificationTemplate.findMany({ where: { key } }),
      this.prisma.user.findMany({ where: { id: { in: userIds }, active: true }, select: { id: true, email: true, name: true } }),
    ]);
    if (!templates.length) { this.log.warn(`No template "${key}"`); return 0; }
    let n = 0;
    for (const u of users) {
      const c = { ...ctx, recipient: { name: u.name, email: u.email } };
      for (const t of templates) {
        const subject = render(t.subject, c);
        const body = render(t.body, c);
        let status = 'delivered';
        if (t.channel === 'EMAIL') {
          try { await this.email.send(u.email, subject, body); status = 'sent'; } catch (e: any) { status = 'failed'; this.log.error(e.message); }
        }
        sent.add(1, { channel: t.channel, status });
        await this.prisma.notification.create({
          data: { userId: u.id, templateKey: key, channel: t.channel, subject, body, status, taskId: task?.id, taskNumber: task?.number },
        });
        n++;
      }
    }
    return n;
  }
}

class NotificationQuery extends PageQuery {
  @IsOptional() @IsString() unread?: string;
}

class TemplateDto {
  @IsString() @Length(1, 300) subject: string;
  @IsString() @Length(1, 5000) body: string;
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private prisma: PrismaService) {}

  @Get()
  async mine(@Query() q: NotificationQuery, @CurrentUser() u: AuthUser) {
    const where = { userId: u.id, channel: 'IN_APP' as Channel, ...(q.unread === 'true' ? { readAt: null } : {}) };
    const [items, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId: u.id, channel: 'IN_APP', readAt: null } }),
    ]);
    return { ...paged(items, total, q), unreadCount };
  }

  @Post('read-all')
  async readAll(@CurrentUser() u: AuthUser) {
    const r = await this.prisma.notification.updateMany({ where: { userId: u.id, channel: 'IN_APP', readAt: null }, data: { readAt: new Date() } });
    return { updated: r.count };
  }

  @Post(':id/read')
  async read(@Param('id') id: string, @CurrentUser() u: AuthUser) {
    const r = await this.prisma.notification.updateMany({ where: { id, userId: u.id, readAt: null }, data: { readAt: new Date() } });
    return { updated: r.count };
  }

  // ── admin ──
  @Get('templates')
  @MinRole('ADMIN')
  templates() {
    return this.prisma.notificationTemplate.findMany({ orderBy: [{ key: 'asc' }, { channel: 'asc' }] });
  }

  @Patch('templates/:id')
  @MinRole('ADMIN')
  async updateTemplate(@Param('id') id: string, @Body() dto: TemplateDto) {
    if (!(await this.prisma.notificationTemplate.findUnique({ where: { id } }))) throw new NotFoundException();
    return this.prisma.notificationTemplate.update({ where: { id }, data: dto });
  }

  /** The "sent mail" log of the email stub. */
  @Get('email-outbox')
  @MinRole('ADMIN')
  async outbox(@Query() q: PageQuery) {
    const where = { channel: 'EMAIL' as Channel };
    const [items, total] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, include: { user: { select: { name: true, email: true } } }, ...skipTake(q) }),
      this.prisma.notification.count({ where }),
    ]);
    return paged(items, total, q);
  }
}

@Module({ controllers: [NotificationsController], providers: [NotificationsService, EmailSender], exports: [NotificationsService] })
export class NotificationsModule {}
