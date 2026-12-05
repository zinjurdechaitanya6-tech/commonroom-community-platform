import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { SearchQueryDto } from './dto/search-query.dto';
import {
  MeilisearchService,
  type SearchClientAdapter,
  type SearchDocument,
} from './meilisearch.service';

export const SEARCH_CLIENT_TOKEN = 'SEARCH_CLIENT_TOKEN';

function escapeFilterValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    @Inject(MeilisearchService)
    private readonly searchClient: SearchClientAdapter,
  ) {}

  async searchWorkspace(
    workspaceId: string,
    userId: string,
    query: SearchQueryDto,
  ) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    // Server-built filter: never accept raw filter strings from client
    const filterParts = [`workspaceId = "${escapeFilterValue(workspaceId)}"`];
    if (query.type !== 'ALL') {
      filterParts.push(`kind = "${escapeFilterValue(query.type)}"`);
    }
    const filter = filterParts.join(' AND ');

    const offset = (query.page - 1) * query.limit;
    const rawResult = await this.searchClient.search(query.q, {
      filter,
      offset,
      limit: query.limit,
    });

    const postIds = rawResult.hits
      .filter((h) => h.kind === 'POST')
      .map((h) => h.entityId);
    const commentIds = rawResult.hits
      .filter((h) => h.kind === 'COMMENT')
      .map((h) => h.entityId);

    // Recheck current visibility & non-deleted status in PostgreSQL
    const [visiblePosts, visibleComments] = await Promise.all([
      postIds.length > 0
        ? this.prisma.post.findMany({
            where: {
              id: { in: postIds },
              workspaceId,
              deletedAt: null,
            },
            select: {
              id: true,
              workspaceId: true,
              categoryId: true,
              title: true,
              body: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
      commentIds.length > 0
        ? this.prisma.comment.findMany({
            where: {
              id: { in: commentIds },
              deletedAt: null,
              post: {
                workspaceId,
                deletedAt: null,
              },
            },
            select: {
              id: true,
              postId: true,
              body: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
    ]);

    const postMap = new Map(visiblePosts.map((p) => [p.id, p]));
    const commentMap = new Map(visibleComments.map((c) => [c.id, c]));

    const items: Array<
      | {
          kind: 'POST';
          id: string;
          workspaceId: string;
          categoryId: string;
          title: string;
          contentMd: string;
          createdAt: Date;
        }
      | {
          kind: 'COMMENT';
          id: string;
          postId: string;
          body: string;
          createdAt: Date;
        }
    > = [];

    for (const hit of rawResult.hits) {
      if (hit.kind === 'POST') {
        const post = postMap.get(hit.entityId);
        if (post) {
          items.push({
            kind: 'POST',
            id: post.id,
            workspaceId: post.workspaceId,
            categoryId: post.categoryId,
            title: post.title,
            contentMd: post.body,
            createdAt: post.createdAt,
          });
        }
      } else if (hit.kind === 'COMMENT') {
        const comment = commentMap.get(hit.entityId);
        if (comment) {
          items.push({
            kind: 'COMMENT',
            id: comment.id,
            postId: comment.postId,
            body: comment.body,
            createdAt: comment.createdAt,
          });
        }
      }
    }

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total: rawResult.estimatedTotalHits,
      },
    };
  }

  /**
   * Re-fetches current PostgreSQL state and indexes or removes the Meilisearch document.
   */
  async syncEntityToIndex(
    kind: 'POST' | 'COMMENT',
    entityId: string,
  ): Promise<'indexed' | 'deleted'> {
    if (kind === 'POST') {
      const post = await this.prisma.post.findFirst({
        where: { id: entityId, deletedAt: null },
        select: {
          id: true,
          workspaceId: true,
          title: true,
          body: true,
          createdAt: true,
        },
      });

      const docId = `post_${entityId}`;
      if (!post) {
        await this.searchClient.deleteDocument(docId);
        return 'deleted';
      }

      const doc: SearchDocument = {
        docId,
        kind: 'POST',
        entityId: post.id,
        workspaceId: post.workspaceId,
        title: post.title,
        body: post.body,
        createdAt: post.createdAt.toISOString(),
      };
      await this.searchClient.upsertDocument(doc);
      return 'indexed';
    }

    const comment = await this.prisma.comment.findFirst({
      where: {
        id: entityId,
        deletedAt: null,
        post: { deletedAt: null },
      },
      select: {
        id: true,
        body: true,
        createdAt: true,
        post: { select: { workspaceId: true } },
      },
    });

    const docId = `comment_${entityId}`;
    if (!comment) {
      await this.searchClient.deleteDocument(docId);
      return 'deleted';
    }

    const doc: SearchDocument = {
      docId,
      kind: 'COMMENT',
      entityId: comment.id,
      workspaceId: comment.post.workspaceId,
      body: comment.body,
      createdAt: comment.createdAt.toISOString(),
    };
    await this.searchClient.upsertDocument(doc);
    return 'indexed';
  }
}
