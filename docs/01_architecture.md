# 01. Project Architecture

> **Status:** Proposed architecture documented. No application code has been scaffolded or migrated yet; any existing runnable app remains intact.

## Overview

Commonroom is a full-stack, real-time collaboration and community platform built as a multi-service monorepo. It separates stateless HTTP business logic, persistent WebSocket connections, asynchronous background processing, full-text search, and binary object storage into clear service boundaries.

## Tech Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Frontend** | Next.js (App Router) + Tailwind CSS | SSR/RSC UI, client interactivity, styling |
| **Backend API** | NestJS | REST API, domain logic, auth/RBAC, job producers |
| **ORM & Database** | Prisma + PostgreSQL | Primary system of record, relational schema & migrations |
| **Realtime** | Socket.IO + Redis | Persistent WebSocket gateway and multi-instance pub/sub |
| **Search** | Meilisearch | Low-latency full-text search and filtering |
| **Background Jobs** | BullMQ (backed by Redis) | Asynchronous queues, retries, scheduled/deferred work |
| **File Storage** | Object Storage (S3-compatible) | **Assumption:** Holds all raw file bytes; Postgres stores metadata & keys only |

## Repository Layout (Proposed)

```text
.
├── apps/
│   ├── web/        # Next.js App Router + Tailwind CSS frontend
│   ├── api/        # NestJS HTTP API + Prisma data layer
│   └── ws/         # Dedicated Socket.IO realtime gateway
└── infra/          # Local dev orchestration (Docker Compose), deployment & infra configs
```

## Service Boundaries

1. **`apps/web` (Frontend)**
   - Owns UI rendering (React Server Components + Client Components), routing, and Tailwind styling.
   - Communicates with `apps/api` over HTTP/REST for mutations and structured queries.
   - Maintains a persistent WebSocket connection to `apps/ws` for live updates.
   - Uploads and downloads raw file bytes directly to/from Object Storage using presigned URLs issued by `apps/api`.

2. **`apps/api` (Core API)**
   - Owns JWT issuance and verification, RBAC authorization (`admin`/`mod`/`member`), validation, and all transactional writes to PostgreSQL via Prisma.
   - Validates signed JWTs on protected HTTP routes via NestJS auth guards, extracting `sub` and role claims into the request context.
   - Acts as the sole writer to core relational entities.
   - Enqueues asynchronous work (search indexing, notifications, media processing, cleanup) into BullMQ.
   - Issues presigned URLs for Object Storage uploads/downloads and queries Meilisearch for search requests.

3. **`apps/ws` (Realtime Gateway)**
   - Owns WebSocket connection lifecycle, JWT handshake validation, and room/channel subscriptions.
   - Validates the client's signed JWT during the Socket.IO connection handshake (signature, `exp`, and `sub` claims) using the shared signing key/JWKS before permitting room joins.
   - Uses the Socket.IO Redis adapter so multiple `apps/ws` instances stay synchronized.
   - Receives domain events published via Redis (from `apps/api` or workers) and fans them out to connected clients. Does not own primary business state.

4. **Backing Data & Infrastructure Services (`infra`)**
   - **PostgreSQL:** Authoritative relational store for all core entities.
   - **Redis:** Shared backing store for BullMQ job queues, Socket.IO pub/sub adapter, and ephemeral presence/rate-limit state.
   - **Meilisearch:** Denormalized full-text search index synced asynchronously from PostgreSQL.
   - **Object Storage:** Durable blob store holding raw attachment/media bytes (never stored in PostgreSQL).

## Core Entities

- **User / Profile:** Identity, credentials/auth subject, display name, avatar key, status.
- **Workspace / Community:** Top-level tenant boundary, settings, slug, ownership.
- **Membership & Role:** Associates `User` to `Workspace` (and optionally `Channel`) with explicit RBAC roles: `admin`, `mod`, and `member`.
- **Category:** Structured grouping/taxonomy for organizing `Post`s within a workspace.
- **Tag:** Flexible topic labels attached to `Post`s for filtering and discovery.
- **Post:** Primary forum/community entry belonging to a `Category` and authored by a `User`, supporting `Tag`s, edits, and soft-deletes.
- **Comment:** Replies (flat or nested) anchored to a `Post`, authored by a `User`.
- **Vote:** Per-user vote (e.g., upvote/downvote) recorded against a `Post` or `Comment`.
- **Bookmark:** User-saved reference to a `Post` for personal recall.
- **Channel / Room:** Real-time conversation container within a workspace (public, private, or direct-message).
- **Channel Message:** Real-time message within a `Channel`, authored by a `User`, supporting edits, soft-deletes, and file attachments.
- **DM Participant:** Associates `User`s to direct-message `Channel`s, tracking participation and read/last-seen state.
- **Notification:** User-targeted alert record (mentions, replies, votes, DMs, moderation events) with read/unread state.
- **File Metadata (`Attachment` / `FileObject`):** Metadata record (`id`, `mimeType`, `size`, `storageKey`, `status`, `uploaderId`) stored in PostgreSQL; raw file bytes live in Object Storage.
- **Report:** User-submitted flag against a `Post`, `Comment`, `Channel Message`, or `User` with reason and triage status.
- **Moderation Action:** Audit record of `admin`/`mod` enforcement actions (e.g., hide, delete, lock, warn, mute, ban) linked to targets and `Report`s.

## Key Architectural Decisions

- **JWT Authentication (Fixed Requirement):** Both `apps/api` and `apps/ws` authenticate requests using signed JWTs. `apps/api` issues and verifies JWTs on HTTP routes via NestJS guards, and `apps/ws` verifies the JWT during the Socket.IO connection handshake (using the same signing key or JWKS) before admitting the socket to rooms.
- **Dedicated `apps/ws` service:** Isolates long-lived stateful WebSocket connections from stateless HTTP request handling in `apps/api`, allowing independent scaling and deployments.
- **Object Storage for file bytes:** Keeps PostgreSQL lean and avoids routing large binary payloads through `apps/api` by using presigned URLs.
- **Async Search & Side Effects via BullMQ:** Decouples user-facing write latency from Meilisearch indexing, notification fan-out, and media post-processing.

## Unresolved Architecture Choices

- **BullMQ Worker Hosting:** Whether workers run inside `apps/api` (simpler deployment initially) or in a dedicated `apps/worker` process/app.
- **JWT Transport & Storage:** How `apps/web` stores and transmits the JWT to `apps/api` and `apps/ws` (recommended default: short-lived access JWT kept in memory or `HttpOnly`, `Secure`, `SameSite=Lax` cookie paired with an `HttpOnly` refresh token cookie, passed to `apps/ws` via `socket.handshake.auth.token` or handshake cookie).
- **Monorepo Tooling & Shared Packages:** Choice of package manager/orchestrator (e.g., pnpm workspaces, Turborepo, Nx) and where shared TypeScript types/DTOs/Prisma client live (e.g., `packages/shared`, `packages/db`).
- **Search Permission Filtering:** Whether Meilisearch stores ACL/channel-membership metadata for direct query-time filtering or `apps/api` post-filters/pre-scopes channel IDs before querying.
- **Object Storage Provider:** Specific S3-compatible service for production (AWS S3, Cloudflare R2, GCS) vs local dev (MinIO/LocalStack).
