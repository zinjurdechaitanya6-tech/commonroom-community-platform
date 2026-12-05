# Commonroom

Commonroom is a full-stack community platform combining structured forum discussions, real-time chat channels and direct messages, full-text search, notifications, moderation workflows, outbound webhooks, and object-storage file attachments.

## Executive Summary

For product and engineering managers, Commonroom provides a self-hostable, multi-workspace community hub designed with clear separation of concerns, strict role-based access control, and container-ready deployment:

- **Multi-Workspace Collaboration**: Users can create and manage isolated workspaces, each initialized with a default discussion category (`General`) and public chat channel (`#general`), with role-based permissions (`ADMIN`, `MOD`, `MEMBER`).
- **Structured Discussions and Real-Time Messaging**: Combines threaded posts, Markdown content, nested comments, and upvote/downvote scoring with Socket.IO chat rooms, direct messages, typing/presence indicators, and in-app notifications.
- **Enterprise-Ready Security and Operations**: Implements Argon2id password hashing, rotating HttpOnly refresh cookies with CSRF protection and replay detection, SSRF-hardened HMAC-SHA256 webhooks, S3/MinIO presigned uploads, and a Docker Compose stack with health checks.

## Screenshots

Screenshots and architecture visuals are stored in the `images/` directory and linked below:

- Workspace Feed and Onboarding: ![Workspace Feed](images/workspace-feed.png)
- Post Thread and Voting: ![Post Thread](images/post-thread.png)
- Real-Time Chat and Direct Messages: ![Real-Time Chat](images/realtime-chat.png)

## Architecture Overview

Commonroom is organized as a multi-service application under `apps/` with orchestration in `infra/`:

| Service | Path | Technology | Responsibility |
| --- | --- | --- | --- |
| Web Frontend | `apps/web` | Next.js 15, React, Tailwind CSS | App shell, workspace onboarding, forum feed, post threads, real-time chat, file upload UI, PWA service worker |
| REST API | `apps/api` | NestJS, Prisma, PostgreSQL | Authentication, workspaces, forum, chat persistence, search sync, moderation, webhooks, S3/MinIO presigned uploads |
| Background Worker | `apps/api/src/worker.ts` | BullMQ, Redis | Search indexing, notification fan-out, daily UTC/timezone digest generation, webhook delivery with retries |
| WebSocket Gateway | `apps/ws` | Socket.IO, Redis | Real-time room messaging, room presence/typing, `/notifications` live delivery, sliding-window rate limiting |
| Infrastructure | `infra/` | Docker Compose | PostgreSQL 16, Redis 7, Meilisearch v1.12.8, MinIO S3 storage, migration and bucket-init jobs |

Additional documentation is available in `docs/`:
- [Architecture](docs/01_architecture.md)
- [Data Flow](docs/02_data_flow.md)
- [Module Breakdown](docs/04_modules.md)
- [Execution and Validation Log](docs/06_execution_log.md)

## Key Features

### Authentication and Security
- **Argon2id Hashing**: Passwords hashed using Argon2id.
- **Refresh-Token Rotation**: Access tokens are kept in memory (never stored in `localStorage`). Refresh tokens are stored in `HttpOnly` cookies, hashed in `RefreshSession` records, rotated on every `/auth/refresh` call, and checked for token-family replay.
- **CSRF and Request Limits**: Cookie-based `/auth/refresh` and `/auth/logout` endpoints enforce double-submit `X-CSRF-Token` validation and `Origin` allowlisting. JSON and URL-encoded bodies are capped at `1mb`.

### Workspaces, Forum, and Search
- **Workspace Onboarding**: Authenticated `POST /workspaces` endpoint creates the workspace, assigns `ADMIN` membership to the creator, and provisions a default `General` category and `#general` public channel in a single database transaction.
- **Forum**: Posts, categories, tags, threaded comments, upvote/downvote scoring, and soft deletion.
- **Full-Text Search**: Meilisearch integration (`MEILISEARCH_HOST`) with PostgreSQL re-verification to filter out deleted or unauthorized content.

### Real-Time Chat and Notifications
- **Channels and Direct Messages**: Supports `PUBLIC_CHANNEL`, `PRIVATE_CHANNEL`, and `DM` rooms, enforcing `RoomParticipant` checks for private channels and DMs.
- **WebSocket Gateway**: Validates JWTs on handshake, verifies room access via the API, tracks room presence leases in Redis, and streams notifications to `notify:<userId>`.
- **Daily Digest**: Configurable BullMQ repeatable job generating per-member `SYSTEM` digest notifications from the previous day's visible posts ranked by votes.

### Moderation and Outbound Webhooks
- **Moderation Queue**: Workspace-scoped content reporting, `ADMIN`/`MOD` report resolution (`HIDE`, `DELETE`, `LOCK`, `UNLOCK`, `DISMISS_REPORT`), audit logs (`ModerationAction`), and Redis-backed API rate limiting (`429 Too Many Requests` with `Retry-After`).
- **Webhooks**: `ADMIN`-only endpoint management, AES-256-GCM encrypted signing secrets (`WEBHOOK_SECRET_ENCRYPTION_KEY`), HMAC-SHA256 delivery signatures, BullMQ retries, and SSRF protection (HTTPS-only, private/local/link-local IP and redirect blocking).

### File Uploads and Progressive Web App (PWA)
- **S3 / MinIO Uploads**: Server-generated storage keys, MIME and size validation (`10 MB` limit), `PENDING` to `READY` verification via S3 `HeadObject`, uploader ownership checks on post/message attachment, and download rejection for soft-deleted posts or messages.
- **PWA**: Installable web manifest (`apps/web/public/manifest.webmanifest`), app icons, static shell caching, user- and workspace-partitioned offline feed snapshot fallback, and cache cleanup on logout.

## Repository Structure

```text
.
├── apps/
│   ├── api/                 # NestJS REST API, Prisma schema/migrations, BullMQ worker
│   ├── ws/                  # Socket.IO WebSocket service
│   └── web/                 # Next.js 15 frontend, PWA service worker, Playwright E2E
├── docs/                    # Architecture, data flow, module docs, and execution log
├── images/                  # Screenshots and visual assets for documentation
├── infra/                   # Docker Compose stack and environment template
├── .gitignore
└── README.md
```

## Prerequisites

- Node.js 22+ and npm
- Docker and Docker Compose (recommended for full-stack local runs)
- PostgreSQL 16 and Redis 7 (if running services directly without Docker)

## Getting Started (Docker Compose)

1. Copy the infrastructure environment template and configure your local secrets (never commit `.env` files):

   ```bash
   cp infra/.env.example infra/.env
   ```

2. Generate a 64-character hex key for `WEBHOOK_SECRET_ENCRYPTION_KEY` and set a strong `JWT_SECRET` in `infra/.env`:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

3. Build and start all services (`postgres`, `redis`, `meilisearch`, `minio`, `minio-init`, `migrate`, `api`, `worker`, `ws`, `web`):

   ```bash
   docker compose -f infra/docker-compose.yml --env-file infra/.env up -d --build
   ```

4. Open the application:
   - Web App: `http://localhost:3000`
   - REST API: `http://localhost:3001`
   - WebSocket Service: `http://localhost:3002` (or `WS_HOST_PORT` if overridden)
   - MinIO Console: `http://localhost:9001`

5. Stop the stack when finished:

   ```bash
   docker compose -f infra/docker-compose.yml --env-file infra/.env down
   ```

## Local Development (Without Docker for App Processes)

Each service includes its own `.env.example` (`apps/api/.env.example`, `apps/ws/.env.example`, `apps/web/.env.example`). Copy each to `.env` before running locally:

```bash
# API & Prisma
cd apps/api
cp .env.example .env
npm install
npx prisma migrate deploy
npm run start:dev

# BullMQ Worker (in a separate terminal)
cd apps/api
npm run build && node dist/worker.js

# WebSocket Service
cd apps/ws
cp .env.example .env
npm install
npm run dev

# Web Frontend
cd apps/web
cp .env.example .env
npm install
npm run dev
```

## Testing and Verification

### Unit and Build Checks

```bash
# API: Prisma validation, build, and 45 unit tests
cd apps/api && npx prisma validate && npm run build && npm test

# WebSocket: build and 8 unit tests
cd apps/ws && npm run build && npm test

# Web: Next.js production build and unit tests
cd apps/web && npm run build && npm test
```

### End-to-End (E2E) Tests

Use a dedicated test database (for example, `commonroom_test`) so development or production data is never affected:

```bash
# API Jest/Supertest E2E
cd apps/api
DATABASE_URL="postgresql://<user>@127.0.0.1:5432/commonroom_test?schema=public" npm run test:e2e

# Web Playwright E2E (against running Compose stack)
cd apps/web
npx playwright install chromium
npm run test:e2e
```
