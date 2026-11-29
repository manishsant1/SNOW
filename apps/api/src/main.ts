import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';

export async function configure(app: any) {
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableCors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173', credentials: true });
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await configure(app);
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('ITSM API').setVersion('0.1').addBearerAuth().build(),
  );
  SwaggerModule.setup('api/docs', app, doc);
  await app.listen(process.env.PORT ?? 3000);
  console.log(`API on :${process.env.PORT ?? 3000}  docs at /api/docs`);
}

if (require.main === module) bootstrap();
