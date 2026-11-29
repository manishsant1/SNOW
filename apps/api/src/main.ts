import 'dotenv/config';
import { httpMetrics } from './telemetry/telemetry'; // after dotenv, before the app: reads OTEL_* env
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { join } from 'path';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { NoNullBytesPipe } from './common/null-byte.pipe';

export async function configure(app: any) {
  app.setGlobalPrefix('api/v1');
  app.use(httpMetrics); // first, so every request (including auth and static files) is counted
  app.use(cookieParser());
  app.useGlobalPipes(new NoNullBytesPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173', credentials: true });
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  await configure(app);
  app.enableShutdownHooks(); // flush metrics on SIGTERM
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('ITSM API').setVersion('0.1').addBearerAuth().build(),
  );
  SwaggerModule.setup('api/docs', app, doc);
  // In production the built web app ships next to the API (dist/../public) and is served from the same origin.
  const pub = join(__dirname, '..', 'public');
  if (existsSync(pub)) {
    app.useStaticAssets(pub);
    app.use((req: any, res: any, next: any) => (req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile(join(pub, 'index.html')) : next()));
  }
  await app.listen(process.env.PORT ?? 3000);
  console.log(`API on :${process.env.PORT ?? 3000}  docs at /api/docs`);
}

if (require.main === module) bootstrap();
