import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { MfaController } from './mfa.controller';
import { MfaService } from './mfa.service';

@Module({
  imports: [JwtModule.register({ global: true })],
  controllers: [AuthController, MfaController],
  providers: [AuthService, MfaService],
  exports: [MfaService],
})
export class AuthModule {}
