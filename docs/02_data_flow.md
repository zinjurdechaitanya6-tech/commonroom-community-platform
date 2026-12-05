# 02. Data Flow

> **Status:** Proposed data flows documented for the Commonroom architecture (Next.js App Router + Tailwind, NestJS + Prisma + PostgreSQL, Socket.IO + Redis, Meilisearch, and BullMQ). No code has been scaffolded or migrated yet.

## 1. Authentication & JWT Validation Flow

1. **Token Issuance (`apps/api`):** On sign-up/login or refresh, `apps/api` issues a signed JWT containing user identity (`sub`) and role/scope claims.
2. **HTTP Request Validation (`apps/api`):** `apps/web` sends the JWT on protected API requests (recommended default: short-lived access JWT via `Authorization: Bearer` or `HttpOnly`, `Secure`, `SameSite=Lax` cookie, paired with an `HttpOnly` refresh cookie). A NestJS auth guard verifies the JWT signature, expiration (`exp`), and claims before any handler executes.
3. **Socket.IO Handshake Validation (`apps/ws`):** When `apps/web` opens a WebSocket connection to `apps/ws`, `apps/ws` middleware validates the JWT from `socket.handshake.auth.token` (or handshake headers/cookies) using the shared signing key/JWKS before admitting the socket or allowing `room:join`.

## 2. End-to-End Write & Realtime Broadcast Flow

1. **Client Action:** A user performs an action in `apps/web` (e.g., publishes a `Post`, adds a `Comment`, toggles a `Vote` or `Bookmark`, sends a `Channel Message`, or submits a `Report`).
2. **HTTP Mutation:** `apps/web` sends an authenticated JSON request with a valid JWT to `apps/api` (NestJS).
3. **Validation, RBAC & Persistence:** `apps/api` validates the JWT and payloads, enforces `admin`/`mod`/`member` permissions, and writes to **PostgreSQL** via **Prisma** inside a transaction.
4. **Event & Job Dispatch:** Upon commit, `apps/api`:
   - Publishes a realtime event payload to **Redis** (Socket.IO emitter/pub-sub).
   - Enqueues asynchronous follow-up jobs (search indexing, notifications, moderation alerts) into **BullMQ** (backed by Redis).
5. **Realtime Fan-out:** `apps/ws` receives the event from Redis and broadcasts it over **Socket.IO** to all authenticated clients subscribed to the target workspace, channel, DM, or user room.
6. **UI Reconciliation:** `apps/web` receives the Socket.IO event and reconciles client state.

## 3. Read & Search Flow

### Structured Reads
- `apps/web` requests categories, tags, posts, comments, bookmarks, channel messages, DM conversations, notifications, or moderation queues from `apps/api`.
- `apps/api` enforces `admin`/`mod`/`member` access rules and queries **PostgreSQL** via **Prisma**, returning JSON DTOs (including file metadata and short-lived presigned/CDN URLs where applicable).

### Full-Text Search
- `apps/web` submits a search query to `apps/api` (`GET /search`).
- `apps/api` scopes the query to workspaces, categories, and channels/DMs the user is authorized to access and queries **Meilisearch**.
- Meilisearch returns ranked document IDs and highlights; `apps/api` returns the scoped results to `apps/web`.

## 4. File & Attachment Flow (Object Storage Assumption)

> **Assumption:** Object Storage holds all raw file bytes. PostgreSQL stores only `File Metadata` (`id`, `mimeType`, `size`, `storageKey`, `status`, `uploaderId`).

### Upload Path
1. `apps/web` requests an upload slot from `apps/api` (filename, MIME type, byte size, target post/message context).
2. `apps/api` validates permissions/quotas, creates a pending `File Metadata` record in PostgreSQL, and returns a short-lived **presigned PUT/POST URL** for Object Storage.
3. `apps/web` uploads raw file bytes **directly to Object Storage** (bypassing `apps/api` bandwidth).
4. `apps/web` confirms completion to `apps/api` (or Object Storage triggers a webhook).
5. `apps/api` marks the `File Metadata` record ready and enqueues a `media-processing` job in **BullMQ** (thumbnails, metadata extraction, safety checks).

### Download / View Path
1. `apps/web` requests file access via `apps/api` (or receives file metadata attached to a post/channel message).
2. `apps/api` verifies the user's permission to view the parent post/channel/DM and returns a short-lived **presigned GET URL** (or signed CDN URL).
3. `apps/web` fetches raw bytes directly from Object Storage.

## 5. Search Indexing Flow (Meilisearch + BullMQ)

1. Any create/update/soft-delete/moderation change on searchable entities (`Post`, `Comment`, `Channel Message`, `Category`, `Tag`, `User`) in `apps/api` enqueues a job on the `search-index` **BullMQ** queue.
2. A BullMQ worker pulls the job from Redis, formats the latest record from PostgreSQL, and upserts or deletes the document in **Meilisearch**.
3. Failed indexing jobs are retried with exponential backoff via BullMQ.

## 6. Background Job Flow (BullMQ + Redis)

- **Producers:** `apps/api` enqueues jobs after successful PostgreSQL commits.
- **Broker:** **Redis** stores queue state, delayed jobs, and retry metadata.
- **Consumers:** BullMQ workers process jobs asynchronously (search sync, notification fan-out, media processing, moderation escalation, periodic cleanup) without blocking HTTP request threads.
