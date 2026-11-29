import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { MfaController } from './mfa.controller';
import { MfaService } from './mfa.service';
import { AuthRateLimitGuard } from './rate-limit.guard';
import { UserStateService } from './user-state.service';

@Module({
  imports: [JwtModule.register({ global: true })],
  controllers: [AuthController, MfaController],
  providers: [AuthService, MfaService, UserStateService, AuthRateLimitGuard],
  exports: [MfaService, UserStateService],
})
export class AuthModule {}
