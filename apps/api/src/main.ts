import 'dotenv/config';
import { httpMetrics } from './telemetry/telemetry'; // after dotenv, before the app: reads OTEL_* env
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { join } from 'path';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { NoNullBytesPipe } from './common/null-byte.pipe';

const isProd = () => process.env.NODE_ENV === 'production';
/** The browser origin allowed to call the API with credentials (same default as CORS below). */
const webOrigin = () => process.env.WEB_ORIGIN || 'http://localhost:5173';
/** The interactive API docs expose the whole API surface: on in development, off in production unless ENABLE_API_DOCS=1. */
const docsEnabled = () => !isProd() || process.env.ENABLE_API_DOCS === '1';

/**
 * Security headers. The content policy only allows scripts and styles from this origin (no inline script), forbids
 * framing, and limits form posts and base URLs. React sets a few inline style attributes (progress bars), so only
 * style *attributes* are allowed inline. Swagger UI needs inline scripts, so the docs path gets the other policy.
 */
const headers = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      styleSrcAttr: ["'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'], // data: for the MFA QR code
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
  crossOriginResourcePolicy: { policy: 'same-origin' },
  referrerPolicy: { policy: 'no-referrer' },
});
const docsHeaders = helmet({ contentSecurityPolicy: false });

/** POSTs that act on the refresh cookie must come from this site. (SameSite=Lax already blocks the usual cross-site attack; this is the second lock.) */
const COOKIE_POSTS = /^\/api\/v1\/auth\/(refresh|logout)$/;
function sameSiteOnly(req: any, res: any, next: () => void) {
  if (req.method === 'POST' && COOKIE_POSTS.test(req.path)) {
    const origin: string | undefined = req.headers.origin;
    let sameSite = req.headers['sec-fetch-site'] !== 'cross-site';
    if (origin) {
      try { sameSite = sameSite && (origin === webOrigin() || new URL(origin).host === req.headers.host); } catch { sameSite = false; }
    }
    if (!sameSite) return res.status(403).json({ statusCode: 403, message: 'Cross-site request refused' });
  }
  next();
}

export async function configure(app: any) {
  // Behind Azure's front end the client IP and protocol arrive in X-Forwarded-* headers; trust exactly one hop in production.
  app.getHttpAdapter().getInstance().set('trust proxy', Number(process.env.TRUST_PROXY ?? (isProd() ? 1 : 0)));
  app.setGlobalPrefix('api/v1');
  app.use(httpMetrics); // first, so every request (including auth and static files) is counted
  app.use((req: any, res: any, next: any) => (req.path.startsWith('/api/docs') ? docsHeaders(req, res, next) : headers(req, res, next)));
  app.use(sameSiteOnly);
  app.use(cookieParser());
  app.useGlobalPipes(new NoNullBytesPipe(), new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableCors({ origin: webOrigin(), credentials: true });
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  await configure(app);
  app.enableShutdownHooks(); // flush metrics on SIGTERM
  if (docsEnabled()) {
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('ITSM API').setVersion('0.1').addBearerAuth().build());
    SwaggerModule.setup('api/docs', app, doc);
  }
  // In production the built web app ships next to the API (dist/../public) and is served from the same origin.
  const pub = join(__dirname, '..', 'public');
  if (existsSync(pub)) {
    app.useStaticAssets(pub);
    app.use((req: any, res: any, next: any) => (req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile(join(pub, 'index.html')) : next()));
  }
  await app.listen(process.env.PORT ?? 3000);
  console.log(`API on :${process.env.PORT ?? 3000}${docsEnabled() ? '  docs at /api/docs' : '  (API docs disabled)'}`);
}

if (require.main === module) bootstrap();
