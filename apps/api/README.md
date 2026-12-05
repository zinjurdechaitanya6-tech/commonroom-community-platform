# `@commonroom/api`

## Unit Tests

```bash
npm run build
npm test
```

Unit tests (`dist/**/*.spec.js`) use mocked dependencies and do not require a running database.

## Integration Tests

Integration tests (`dist/**/*.integration.js`) run against a real PostgreSQL database with applied Prisma migrations and **require `DATABASE_URL`**.

```bash
DATABASE_URL="postgresql://chaitanya@127.0.0.1:5432/commonroom?schema=public" ./node_modules/.bin/prisma migrate deploy
npm run build
DATABASE_URL="postgresql://chaitanya@127.0.0.1:5432/commonroom?schema=public" npm run test:integration
```

## Rate Limiting

API rate limits (`auth/register`, `auth/login`, post/comment/message creation, reporting, and moderation/webhook routes) use an in-memory sliding-window store (`RateLimitService`) and return HTTP `429 Too Many Requests` with a `Retry-After` header. Because the store is in-memory, limits apply **per API process**; multi-instance deployments should swap in a Redis-backed store.

## Daily Digest & Webhooks

- **Daily Digest (`DIGEST_CRON`, `DIGEST_TIMEZONE`):** Configurable repeatable BullMQ scheduler (`daily-digest`) defaulting to `0 8 * * *` in `UTC`. Computes the prior-day post window and `digestDate` in `DIGEST_TIMEZONE` and emits in-app `SYSTEM` notifications ranked by vote score.
- **Webhooks (`WEBHOOK_SECRET_ENCRYPTION_KEY`):** Required at startup (must be at least 32 characters and not a placeholder); encrypts endpoint secrets at rest with AES-256-GCM. Generate a key with:
  ```bash
  openssl rand -hex 32
  ```
  Requires `ADMIN` workspace membership and blocks non-HTTPS / private / local / redirect SSRF targets.

## Body & File Upload Limits

- **JSON / Form Body Limit:** `1mb` enforced in `src/main.ts`.
- **Direct S3/MinIO Uploads:** Maximum `10 MB` (`MAX_UPLOAD_BYTES = 10485760`), restricted to `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `application/pdf`, and `text/plain`.

## Jest / Supertest E2E Tests

Run against a dedicated test database (`DATABASE_URL` pointing to a test DB):

```bash
DATABASE_URL="postgresql://chaitanya@127.0.0.1:5432/commonroom_test?schema=public" npm run test:e2e
```



