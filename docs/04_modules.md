# 04. Modules & Components

> **Status:** Proposed module breakdown for the Commonroom architecture (Next.js App Router + Tailwind, NestJS + Prisma + PostgreSQL, Socket.IO + Redis, Meilisearch, and BullMQ). No code has been scaffolded or migrated yet.

## Module Index (by Workspace App)

| Path | Stack | Responsibility |
| :--- | :--- | :--- |
| `apps/web` | Next.js App Router + Tailwind | User interface, routing, API client, Socket.IO client |
| `apps/api` | NestJS + Prisma + PostgreSQL | Core REST API, auth/RBAC (`admin`/`mod`/`member`), persistence, BullMQ producers |
| `apps/ws` | Socket.IO + Redis | WebSocket gateway, room management, realtime event broadcast |
| `infra` | Docker Compose / IaC | PostgreSQL, Redis, Meilisearch, Object Storage local/deploy setup |

---

## 1. `apps/api` — API Areas (NestJS Modules)

- **Authentication (`auth`)**
  - Sign-up/login, signed JWT issuance and refresh, NestJS JWT verification guard (signature, `exp`, `sub`, and role claims), and current user profile (`/auth/*`, `/me`).
- **Workspaces & Memberships (`workspaces`, `members`)**
  - Workspace creation/settings, member invitations, and RBAC enforcement for `admin`, `mod`, and `member` roles (`/workspaces/*`).
- **Categories & Tags (`categories`, `tags`)**
  - Category CRUD (admin/mod managed) and tag management/assignment for organizing posts (`/categories/*`, `/tags/*`).
- **Posts, Comments, Votes & Bookmarks (`posts`, `comments`, `votes`, `bookmarks`)**
  - Paginated post feeds filtered by category/tag, post CRUD, comment threads, per-user vote toggling on posts/comments, and personal bookmarking (`/posts/*`, `/comments/*`, `/votes/*`, `/bookmarks/*`).
- **Channels, Channel Messages & DMs (`channels`, `messages`, `dms`)**
  - Public/private channel CRUD, channel message history and mutations, and DM channel creation with `DM Participant` membership and read-cursor tracking (`/channels/*`, `/dms/*`).
- **Files & Attachments (`files`)**
  - Presigned upload URL generation, upload completion confirmation, presigned download URL issuance, and `File Metadata` management (`/files/presign`, `/files/:id/complete`, `/files/:id/url`).
- **Search (`search`)**
  - Full-text search across posts, comments, channel messages, and users backed by Meilisearch with workspace/channel/DM permission scoping (`/search`).
- **Notifications (`notifications`)**
  - User notification feed (mentions, replies, votes, DMs, moderation notices), read/unread state, and preferences (`/notifications/*`).
- **Reports & Moderation (`reports`, `moderation`)**
  - User report submission (`Post`, `Comment`, `Channel Message`, `User`) and `admin`/`mod` triage queues with audited `Moderation Action` endpoints (`/reports/*`, `/moderation/*`).
- **Health & Observability (`health`)**
  - Liveness/readiness probes checking PostgreSQL, Redis, and Meilisearch connectivity (`/health`).

---

## 2. `apps/ws` — Realtime Events (Socket.IO + Redis)

### Connection & Handshake Auth
- **JWT Handshake Middleware:** Validates the client's signed JWT (`socket.handshake.auth.token` or handshake headers/cookies) against the shared signing key/JWKS on connect, rejecting unauthenticated or expired tokens before admitting the socket.

### Client -> Server (Commands / Subscriptions)
- `room:join` — Subscribe socket to a workspace, channel, DM, or personal user room (after authorization check).
- `room:leave` — Unsubscribe socket from a room.
- `typing:start` / `typing:stop` — Ephemeral typing indicator signals within a channel, DM, or comment thread.
- `presence:heartbeat` — Keepalive / active status update stored ephemerally in Redis.

### Server -> Client (Broadcast Events)
- `message:created` / `message:updated` / `message:deleted` — Live `Channel Message` or DM updates.
- `post:created` / `post:updated` / `post:deleted` — Live forum `Post` feed updates.
- `comment:created` / `comment:updated` / `comment:deleted` — Live `Comment` updates on viewed posts.
- `vote:updated` — Updated vote aggregates on a `Post` or `Comment`.
- `typing:update` — Broadcast of who is currently typing in a channel/DM.
- `presence:update` — User online/away/offline state changes.
- `notification:new` — Targeted push to a user's personal room for mentions, replies, DMs, or moderation alerts.
- `moderation:action` — Realtime visibility/lock updates when an `admin`/`mod` acts on content.

---

## 3. Background Jobs (BullMQ Queues)

- **`search-index` Queue**
  - Upserts or removes `Post`, `Comment`, `Channel Message`, `Category`, `Tag`, and `User` documents in **Meilisearch** after PostgreSQL writes.
- **`notifications` Queue**
  - Resolves mentions, thread/post subscribers, and DM recipients; writes `Notification` rows to PostgreSQL; emits `notification:new` via Redis/Socket.IO; and dispatches email/push digests.
- **`media-processing` Queue**
  - Processes newly uploaded objects in **Object Storage** (thumbnail generation, dimensions/duration extraction, content/safety scanning) and updates `File Metadata`.
- **`moderation` Queue**
  - Alerts `admin`/`mod` users on new `Report`s and processes automated moderation/escalation rules.
- **`cleanup` Queue**
  - Scheduled/delayed jobs to prune orphaned pending `File Metadata` records, expired invites/refresh tokens, and unreferenced Object Storage objects.

---

## 4. `apps/web` — Frontend Modules (Next.js App Router + Tailwind)

- **Route Groups & Layouts:** Auth routes, workspace shell (sidebar + channel/category navigation), post feed & detail/comment views, channel/DM chat views, bookmarks, search modal, and `admin`/`mod` moderation dashboard.
- **State & Networking:** Typed API client for `apps/api`, Socket.IO client provider for `apps/ws`, optimistic UI updates reconciled with realtime events.
- **Media Uploader:** Client-side presigned upload flow directly to Object Storage with progress tracking.

---

## 5. `infra` — Infrastructure Modules

- **Local Development Stack:** Container definitions for PostgreSQL, Redis, Meilisearch, and an S3-compatible Object Storage emulator (e.g., MinIO).
- **Configuration & Deployment:** Environment templates, service healthchecks, and deployment manifests for `web`, `api`, and `ws`.
