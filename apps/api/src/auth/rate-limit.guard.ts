import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { counter } from '../telemetry/telemetry';

const limited = counter('itsm.auth.rate_limited', 'Requests refused by the sign-in rate limit');

/**
 * Per-client-IP rate limit for the sign-in endpoints (login, refresh, MFA verify), sliding window, in memory.
 *   AUTH_RATE_LIMIT      requests allowed per window and IP (default 30; 0 disables; off under NODE_ENV=test unless set)
 *   AUTH_RATE_WINDOW_S   window length in seconds (default 60)
 * In memory means per server instance: fine for one App Service instance, and still useful with several (each limits
 * independently). The per-account lockout in AuthService is shared through the database.
 * The client IP is only trustworthy when Express `trust proxy` is set to match the real proxy chain (see main.ts).
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private hits = new Map<string, number[]>();
  private sweeper = setInterval(() => this.sweep(), 60_000).unref();

  canActivate(ctx: ExecutionContext) {
    const configured = process.env.AUTH_RATE_LIMIT;
    const limit = configured !== undefined ? Number(configured) : process.env.NODE_ENV === 'test' ? 0 : 30;
    if (!limit) return true;
    const windowMs = Number(process.env.AUTH_RATE_WINDOW_S ?? 60) * 1000;

    const req = ctx.switchToHttp().getRequest();
    const res = ctx.switchToHttp().getResponse();
    const key = `${req.ip}|${req.route?.path ?? req.path}`;
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      const retry = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retry));
      limited.add(1);
      throw new HttpException(`Too many attempts. Please wait ${retry} seconds and try again.`, HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  private sweep() {
    const cutoff = Date.now() - Number(process.env.AUTH_RATE_WINDOW_S ?? 60) * 1000;
    for (const [k, v] of this.hits) if (!v.some((t) => t > cutoff)) this.hits.delete(k);
  }
}
