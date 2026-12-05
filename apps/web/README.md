# `@commonroom/web`

Next.js App Router + Tailwind CSS frontend for Commonroom.

## Environment Setup

Copy `.env.example` to `.env.local` and configure:

- `NEXT_PUBLIC_API_URL`: Base URL of `apps/api` (default `http://localhost:3001`)
- `NEXT_PUBLIC_WS_URL`: Base URL of `apps/ws` (default `http://localhost:3002`)

Ensure `apps/api` (`CORS_ORIGINS` includes `http://localhost:3000`) and `apps/ws` (`WS_CORS_ORIGINS` includes `http://localhost:3000`), along with PostgreSQL and Redis, are running for full live functionality.

## Commands

```bash
npm run dev
npm run build
npm run start
```
