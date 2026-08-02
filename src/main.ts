import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';

import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import type { EnvironmentVariables } from './config/env.validation';

async function bootstrap(): Promise<void> {
  // rawBody keeps the unparsed request buffer alongside the parsed body. Stripe
  // and Paystack both sign the exact bytes they sent, so re-serialising the
  // parsed object produces a different string and every signature fails.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const config = app.get(ConfigService<EnvironmentVariables, true>);

  app.setGlobalPrefix('api');

  // Auth tokens live in httpOnly cookies, so the browser must be allowed to
  // send credentials — which means the origin has to be an explicit allowlist,
  // never a wildcard.
  app.enableCors({
    origin: [config.get('FRONTEND_URL', { infer: true })],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  app.use(cookieParser());

  app.useGlobalPipes(
    new ValidationPipe({
      // Strip properties with no matching DTO decorator instead of passing them
      // through to Prisma — this is what stops a client from setting fields it
      // has no business setting (ownerId, role, status, ...).
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  app.useGlobalFilters(new AllExceptionsFilter());

  app.enableShutdownHooks();

  const port = config.get('PORT', { infer: true });
  // await app.listen(port);
  await app.listen(process.env.PORT || 8000, '0.0.0.0');

  Logger.log(
    `Laterr API listening on http://localhost:${port}/api`,
    'Bootstrap',
  );
}

void bootstrap();
