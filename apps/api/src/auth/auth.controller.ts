import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { mfaRequiredFor } from './mfa.service';

class LoginDto {
  @IsEmail() email: string;
  @IsString() @MinLength(1) password: string;
}

export const COOKIE = 'refresh_token';
export const cookieOpts = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/api/v1/auth',
  maxAge: 7 * 24 * 3600 * 1000,
};

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService, private prisma: PrismaService) {}

  /**
   * Step one of sign-in. Returns a session, or, when the account uses MFA, `{ mfaRequired: true, mfaToken }`
   * (then call POST /auth/mfa/verify). A role that must use MFA but has not enrolled gets `{ mfaSetupRequired: true, mfaToken }`.
   */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.login(dto.email, dto.password);
    if (r.kind === 'mfa_required') return { mfaRequired: true, mfaToken: r.mfaToken };
    if (r.kind === 'mfa_setup_required') return { mfaSetupRequired: true, mfaToken: r.mfaToken };
    res.cookie(COOKIE, r.refreshToken, cookieOpts);
    return { user: r.user, accessToken: r.accessToken };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.refresh(req.cookies?.[COOKIE]);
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
  @Get('me')
  async me(@CurrentUser() u: AuthUser) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: u.id },
      include: { memberships: { include: { group: { select: { id: true, name: true } } } } },
    });
    return { ...this.auth.publicUser(user), mfaRequired: mfaRequiredFor(user.role), groups: user.memberships.map((m) => m.group) };
  }
}
