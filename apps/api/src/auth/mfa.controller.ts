import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { clientMeta, COOKIE, cookieOpts } from './auth.controller';
import { AuthRateLimitGuard } from './rate-limit.guard';
import { MfaService } from './mfa.service';
import { UserStateService } from './user-state.service';

class ProofDto {
  @IsOptional() @IsString() @Length(6, 8) code?: string; // 6 digits; a little slack for pasted spaces
  @IsOptional() @IsString() @Length(8, 20) recoveryCode?: string;
}
class VerifyDto extends ProofDto {
  @IsString() mfaToken: string;
}
class SetupDto {
  /** Only when enrolment is forced at sign-in (no session yet). Otherwise authenticate with the bearer token. */
  @IsOptional() @IsString() mfaToken?: string;
}
class EnableDto extends SetupDto {
  @IsString() @Length(6, 8) code: string;
}
class DisableDto extends ProofDto {
  @IsString() @Length(1, 200) password: string;
}

@ApiTags('mfa')
@Controller('auth/mfa')
export class MfaController {
  constructor(private mfa: MfaService, private auth: AuthService, private jwt: JwtService, private prisma: PrismaService, private state: UserStateService) {}

  /** Second step of sign-in: trade the mfaToken + a code for a session. */
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post('verify')
  @HttpCode(200)
  async verify(@Body() dto: VerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.mfa.completeLogin(dto.mfaToken, dto);
    const s = await this.auth.startSession(user, clientMeta(req));
    res.cookie(COOKIE, s.refreshToken, cookieOpts);
    return { user: s.user, accessToken: s.accessToken };
  }

  @ApiBearerAuth()
  @Get('status')
  status(@CurrentUser() u: AuthUser) {
    return this.mfa.status(u.id);
  }

  /** Who is enrolling: a signed-in user (bearer token) or someone being forced to enrol at sign-in (mfaToken). */
  private async enrolee(req: Request, mfaToken?: string): Promise<{ id: string; forced: boolean }> {
    if (mfaToken) return { id: await this.mfa.readToken(mfaToken, 'mfa-setup'), forced: true };
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) throw new UnauthorizedException('Sign in first');
    try {
      const p = await this.jwt.verifyAsync(h.slice(7), { secret: process.env.JWT_ACCESS_SECRET });
      const s = await this.state.get(p.sub); // a revoked or deactivated user's token must not start enrolment either
      if (!s || !s.active || s.tokenVersion !== p.tv) throw new Error('revoked');
      return { id: p.sub, forced: false };
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }

  @Public() // authenticates itself: bearer token OR mfaToken (see enrolee)
  @Post('setup')
  @HttpCode(200)
  async setup(@Req() req: Request, @Body() dto: SetupDto) {
    return this.mfa.beginSetup((await this.enrolee(req, dto.mfaToken)).id);
  }

  @Public()
  @Post('enable')
  @HttpCode(200)
  async enable(@Req() req: Request, @Body() dto: EnableDto, @Res({ passthrough: true }) res: Response) {
    const who = await this.enrolee(req, dto.mfaToken);
    const { recoveryCodes } = await this.mfa.confirmSetup(who.id, dto.code);
    if (!who.forced) return { recoveryCodes };
    // Forced enrolment at sign-in: finishing it completes the sign-in.
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: who.id } });
    const s = await this.auth.startSession(user, clientMeta(req));
    res.cookie(COOKIE, s.refreshToken, cookieOpts);
    return { recoveryCodes, user: s.user, accessToken: s.accessToken };
  }

  @ApiBearerAuth()
  @Post('disable')
  @HttpCode(204)
  async disable(@CurrentUser() u: AuthUser, @Body() dto: DisableDto) {
    await this.mfa.disable(u.id, dto.password, dto);
  }

  @ApiBearerAuth()
  @Post('recovery-codes')
  @HttpCode(200)
  recoveryCodes(@CurrentUser() u: AuthUser, @Body() dto: ProofDto) {
    return this.mfa.regenerateRecoveryCodes(u.id, dto);
  }
}
