import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsString, Length, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { AllowPendingPasswordChange, AuthUser, CurrentUser, Public } from '../common/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, ClientMeta, demoLoginsDisabled } from './auth.service';
import { mfaRequiredFor } from './mfa.service';
import { MIN_LENGTH } from './password';
import { AuthRateLimitGuard } from './rate-limit.guard';

class LoginDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) password: string;
}
class ChangePasswordDto {
  @IsString() @Length(1, 200) currentPassword: string;
  @IsString() @Length(1, 200) newPassword: string; // strength rules are checked in the service so every problem is reported at once
}

export const COOKIE = 'refresh_token';
export const cookieOpts = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/api/v1/auth',
  maxAge: 7 * 24 * 3600 * 1000,
};

/** Who is calling, for the "signed-in devices" list and audit entries. */
export const clientMeta = (req: Request): ClientMeta => ({ ip: req.ip, userAgent: req.headers['user-agent'] });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService, private prisma: PrismaService) {}

  /** What the sign-in screen needs to know before anyone is signed in. */
  @Public()
  @Get('config')
  config() {
    return { demoAccounts: !demoLoginsDisabled(), passwordMinLength: MIN_LENGTH };
  }

  /**
   * Step one of sign-in. Returns a session, or, when the account uses MFA, `{ mfaRequired: true, mfaToken }`
   * (then call POST /auth/mfa/verify). A role that must use MFA but has not enrolled gets `{ mfaSetupRequired: true, mfaToken }`.
   */
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.login(dto.email, dto.password, clientMeta(req));
    if (r.kind === 'mfa_required') return { mfaRequired: true, mfaToken: r.mfaToken };
    if (r.kind === 'mfa_setup_required') return { mfaSetupRequired: true, mfaToken: r.mfaToken };
    res.cookie(COOKIE, r.refreshToken, cookieOpts);
    return { user: r.user, accessToken: r.accessToken };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.refresh(req.cookies?.[COOKIE], clientMeta(req));
    res.cookie(COOKIE, r.refreshToken, cookieOpts);
    return { user: r.user, accessToken: r.accessToken };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, { path: cookieOpts.path });
  }

  @ApiBearerAuth()
  @AllowPendingPasswordChange()
  @Get('me')
  async me(@CurrentUser() u: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: u.id },
      include: { memberships: { include: { group: { select: { id: true, name: true } } } } },
    });
    return { ...this.auth.publicUser(user), mfaRequired: mfaRequiredFor(user.role), groups: user.memberships.map((m) => m.group) };
  }

  /**
   * Change your own password. Every other device is signed out; this one gets a fresh session in the response.
   * Also the way out of a forced password change.
   */
  @ApiBearerAuth()
  @AllowPendingPasswordChange()
  @Post('password')
  @HttpCode(200)
  async changePassword(@CurrentUser() u: AuthUser, @Body() dto: ChangePasswordDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const s = await this.auth.changePassword(u.id, dto.currentPassword, dto.newPassword, clientMeta(req));
    res.cookie(COOKIE, s.refreshToken, cookieOpts);
    return { user: s.user, accessToken: s.accessToken };
  }

  // ───────── signed-in devices ─────────
  @ApiBearerAuth()
  @Get('sessions')
  sessions(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.auth.sessions(u.id, req.cookies?.[COOKIE]);
  }

  @ApiBearerAuth()
  @Post('sessions/revoke-others')
  @HttpCode(200)
  revokeOthers(@CurrentUser() u: AuthUser, @Req() req: Request) {
    return this.auth.revokeOtherSessions(u.id, req.cookies?.[COOKIE]);
  }

  @ApiBearerAuth()
  @Delete('sessions/:id')
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.auth.revokeSession(u.id, id);
  }
}
