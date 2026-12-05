import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import type { SearchClientAdapter, SearchDocument } from './meilisearch.service';
import { SearchService } from './search.service';

describe('SearchService', () => {
  it('enforces workspace membership and builds server-side Meilisearch filters', async () => {
    let capturedFilter = '';

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async ({
          where,
        }: {
          where: { workspaceId_userId: { workspaceId: string; userId: string } };
        }) =>
          where.workspaceId_userId.userId === 'member_1'
            ? { id: 'm1', workspaceId: 'ws_1', userId: 'member_1', role: 'MEMBER' }
            : null,
      },
      post: { findMany: async () => [] },
      comment: { findMany: async () => [] },
    } as unknown as PrismaService;

    const mockSearchClient: SearchClientAdapter = {
      search: async (_q, opts) => {
        capturedFilter = opts.filter;
        return { hits: [], estimatedTotalHits: 0 };
      },
      upsertDocument: async () => {},
      deleteDocument: async () => {},
    };

    const service = new SearchService(
      mockPrisma,
      new MembershipService(mockPrisma),
      mockSearchClient,
    );

    await assert.rejects(
      () =>
        service.searchWorkspace('ws_1', 'outsider', {
          q: 'hello',
          type: 'ALL',
          page: 1,
          limit: 20,
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    await service.searchWorkspace('ws_1', 'member_1', {
      q: 'hello',
      type: 'POST',
      page: 1,
      limit: 20,
    });
    assert.equal(capturedFilter, 'workspaceId = "ws_1" AND kind = "POST"');
  });

  it('filters out stale Meilisearch hits whose records are deleted or outside the workspace in PostgreSQL', async () => {
    const staleHits: SearchDocument[] = [
      {
        docId: 'post_visible',
        kind: 'POST',
        entityId: 'post_visible',
        workspaceId: 'ws_1',
        title: 'Visible Post',
        body: 'Body',
        createdAt: new Date().toISOString(),
      },
      {
        docId: 'post_deleted_stale',
        kind: 'POST',
        entityId: 'post_deleted_stale',
        workspaceId: 'ws_1',
        title: 'Deleted Post',
        body: 'Should not appear',
        createdAt: new Date().toISOString(),
      },
      {
        docId: 'comment_deleted_stale',
        kind: 'COMMENT',
        entityId: 'comment_deleted_stale',
        workspaceId: 'ws_1',
        body: 'Deleted comment',
        createdAt: new Date().toISOString(),
      },
    ];

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'm1',
          workspaceId: 'ws_1',
          userId: 'member_1',
          role: 'MEMBER',
        }),
      },
      post: {
        findMany: async () => [
          {
            id: 'post_visible',
            workspaceId: 'ws_1',
            categoryId: 'cat_1',
            title: 'Visible Post',
            body: 'Body',
            createdAt: new Date(),
          },
        ],
      },
      comment: {
        findMany: async () => [],
      },
    } as unknown as PrismaService;

    const mockSearchClient: SearchClientAdapter = {
      search: async () => ({ hits: staleHits, estimatedTotalHits: 3 }),
      upsertDocument: async () => {},
      deleteDocument: async () => {},
    };

    const service = new SearchService(
      mockPrisma,
      new MembershipService(mockPrisma),
      mockSearchClient,
    );

    const res = await service.searchWorkspace('ws_1', 'member_1', {
      q: 'Post',
      type: 'ALL',
      page: 1,
      limit: 20,
    });

    assert.equal(res.items.length, 1);
    assert.equal(res.items[0]?.id, 'post_visible');
  });

  it('re-fetches PostgreSQL state in syncEntityToIndex and removes deleted documents', async () => {
    const upserted: SearchDocument[] = [];
    const deleted: string[] = [];

    const mockPrisma = {
      post: {
        findFirst: async ({ where }: { where: { id: string } }) =>
          where.id === 'post_live'
            ? {
                id: 'post_live',
                workspaceId: 'ws_1',
                title: 'Live',
                body: 'Content',
                createdAt: new Date('2026-01-01T00:00:00Z'),
              }
            : null,
      },
      comment: {
        findFirst: async () => null,
      },
    } as unknown as PrismaService;

    const mockSearchClient: SearchClientAdapter = {
      search: async () => ({ hits: [], estimatedTotalHits: 0 }),
      upsertDocument: async (doc) => {
        upserted.push(doc);
      },
      deleteDocument: async (docId) => {
        deleted.push(docId);
      },
    };

    const service = new SearchService(
      mockPrisma,
      new MembershipService(mockPrisma),
      mockSearchClient,
    );

    const r1 = await service.syncEntityToIndex('POST', 'post_live');
    assert.equal(r1, 'indexed');
    assert.equal(upserted[0]?.docId, 'post_post_live');

    const r2 = await service.syncEntityToIndex('POST', 'post_deleted');
    assert.equal(r2, 'deleted');
    assert.deepEqual(deleted, ['post_post_deleted']);
  });
});
