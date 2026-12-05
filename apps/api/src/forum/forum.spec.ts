import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { CommentsService } from './comments.service';
import { PostsService } from './posts.service';
import { TaxonomyService } from './taxonomy.service';
import { VotesService } from './votes.service';

const now = new Date();

function makePostRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'post_1',
    workspaceId: 'ws_1',
    categoryId: 'cat_1',
    authorId: 'user_author',
    title: 'Hello Commonroom',
    body: '# Markdown body',
    isPinned: false,
    isLocked: false,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    category: { id: 'cat_1', name: 'General', slug: 'general' },
    author: {
      id: 'user_author',
      username: 'author',
      displayName: 'Author',
      avatarKey: null,
    },
    tags: [{ tag: { id: 'tag_1', name: 'News', slug: 'news' } }],
    _count: { comments: 2, votes: 5 },
    ...overrides,
  };
}

function makeCommentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'comment_1',
    postId: 'post_1',
    authorId: 'user_author',
    parentId: null,
    body: 'First comment',
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    author: {
      id: 'user_author',
      username: 'author',
      displayName: 'Author',
      avatarKey: null,
    },
    _count: { replies: 1, votes: 2 },
    ...overrides,
  };
}

describe('Step 4 Forum Services', () => {
  it('paginates and filters workspace posts, excludes deleted comments from _count, and includes score/viewerVote', async () => {
    let capturedFindMany: Record<string, unknown> | undefined;
    let capturedCount: Record<string, unknown> | undefined;

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      post: {
        findMany: async (args: Record<string, unknown>) => {
          capturedFindMany = args;
          return [makePostRow()];
        },
        count: async (args: Record<string, unknown>) => {
          capturedCount = args;
          return 25;
        },
      },
      vote: {
        groupBy: async () => [{ postId: 'post_1', _sum: { value: -2 } }],
        findMany: async () => [{ postId: 'post_1', value: -1 }],
      },
    } as unknown as PrismaService;

    const membershipService = new MembershipService(mockPrisma);
    const votesService = new VotesService(mockPrisma, membershipService);
    const postsService = new PostsService(
      mockPrisma,
      membershipService,
      votesService,
    );

    const res = await postsService.listWorkspacePosts('ws_1', 'user_1', {
      page: 2,
      limit: 10,
      categoryId: 'cat_1',
      tagId: 'tag_1',
    });

    assert.equal(capturedFindMany?.skip, 10);
    assert.equal(capturedFindMany?.take, 10);
    assert.deepEqual(capturedFindMany?.where, {
      workspaceId: 'ws_1',
      deletedAt: null,
      categoryId: 'cat_1',
      tags: { some: { tagId: 'tag_1' } },
    });
    assert.deepEqual(
      (
        capturedFindMany?.include as {
          _count: { select: { comments: unknown } };
        }
      )._count.select.comments,
      { where: { deletedAt: null } },
    );
    assert.deepEqual(capturedCount?.where, capturedFindMany?.where);
    assert.equal(res.items[0]?.contentMd, '# Markdown body');
    assert.equal(res.items[0]?.score, -2);
    assert.equal(res.items[0]?.viewerVote, 'DOWN');
    assert.deepEqual(res.meta, {
      page: 2,
      limit: 10,
      total: 25,
      totalPages: 3,
    });
  });

  it('includes signed score and viewerVote on comment lists and excludes deleted replies from _count', async () => {
    let capturedFindMany: Record<string, unknown> | undefined;

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      post: {
        findFirst: async () => ({ id: 'post_1', workspaceId: 'ws_1' }),
      },
      comment: {
        findMany: async (args: Record<string, unknown>) => {
          capturedFindMany = args;
          return [
            makeCommentRow({ id: 'comment_1' }),
            makeCommentRow({ id: 'comment_2' }),
          ];
        },
        count: async () => 2,
      },
      vote: {
        groupBy: async () => [{ commentId: 'comment_1', _sum: { value: 3 } }],
        findMany: async () => [{ commentId: 'comment_1', value: 1 }],
      },
    } as unknown as PrismaService;

    const membershipService = new MembershipService(mockPrisma);
    const votesService = new VotesService(mockPrisma, membershipService);
    const commentsService = new CommentsService(
      mockPrisma,
      membershipService,
      votesService,
    );

    const res = await commentsService.listPostComments('post_1', 'user_1', {
      page: 1,
      limit: 20,
    });

    assert.deepEqual(
      (
        capturedFindMany?.include as {
          _count: { select: { replies: unknown } };
        }
      )._count.select.replies,
      { where: { deletedAt: null } },
    );
    assert.equal(res.items[0]?.score, 3);
    assert.equal(res.items[0]?.viewerVote, 'UP');
    assert.equal(res.items[1]?.score, 0);
    assert.equal(res.items[1]?.viewerVote, null);
  });

  it('hides cross-workspace posts with NotFoundException and blocks non-member workspace reads', async () => {
    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => null,
      },
      post: {
        findFirst: async () => makePostRow({ workspaceId: 'ws_other' }),
      },
    } as unknown as PrismaService;

    const membershipService = new MembershipService(mockPrisma);
    const votesService = new VotesService(mockPrisma, membershipService);
    const postsService = new PostsService(
      mockPrisma,
      membershipService,
      votesService,
    );

    await assert.rejects(
      () => postsService.getPostById('post_1', 'outsider'),
      (err: unknown) => err instanceof NotFoundException,
    );

    await assert.rejects(
      () =>
        postsService.listWorkspacePosts('ws_other', 'outsider', {
          page: 1,
          limit: 20,
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );
  });

  it('enforces author or ADMIN/MOD ownership on post updates and soft deletes', async () => {
    let softDeletedData: Record<string, unknown> | undefined;

    const makeService = (role: 'MEMBER' | 'MOD' | 'ADMIN', userId: string) => {
      const mockPrisma = {
        workspaceMembership: {
          findUnique: async () => ({
            id: 'mem_1',
            workspaceId: 'ws_1',
            userId,
            role,
          }),
        },
        post: {
          findFirst: async () => ({
            id: 'post_1',
            workspaceId: 'ws_1',
            authorId: 'user_author',
          }),
          update: async (args: { data: Record<string, unknown> }) => {
            softDeletedData = args.data;
            return makePostRow();
          },
        },
      } as unknown as PrismaService;

      const membershipService = new MembershipService(mockPrisma);
      return new PostsService(
        mockPrisma,
        membershipService,
        new VotesService(mockPrisma, membershipService),
      );
    };

    const otherMemberService = makeService('MEMBER', 'user_other');
    await assert.rejects(
      () =>
        otherMemberService.updatePost('post_1', 'user_other', {
          title: 'Hijacked',
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    const modService = makeService('MOD', 'user_mod');
    const delResult = await modService.softDeletePost('post_1', 'user_mod');
    assert.deepEqual(delResult, { deleted: true, id: 'post_1' });
    assert.ok(softDeletedData?.deletedAt instanceof Date);
  });

  it('rejects threaded comment when parentId belongs to another post', async () => {
    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      post: {
        findFirst: async () => ({
          id: 'post_1',
          workspaceId: 'ws_1',
          isLocked: false,
        }),
      },
      comment: {
        findFirst: async () => ({
          id: 'comment_other',
          postId: 'post_2',
        }),
      },
    } as unknown as PrismaService;

    const membershipService = new MembershipService(mockPrisma);
    const commentsService = new CommentsService(
      mockPrisma,
      membershipService,
      new VotesService(mockPrisma, membershipService),
    );

    await assert.rejects(
      () =>
        commentsService.createComment('post_1', 'user_1', {
          body: 'Reply',
          parentId: 'comment_other',
        }),
      (err: unknown) => err instanceof BadRequestException,
    );
  });

  it('returns updated score and viewerVote after vote creation, change, and removal', async () => {
    // Track simulated votes in-memory across create -> change -> remove
    const postVotes = new Map<string, number>([['other_user', 1]]);
    const commentVotes = new Map<string, number>();

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      post: {
        findFirst: async () => ({ id: 'post_1', workspaceId: 'ws_1' }),
      },
      comment: {
        findFirst: async () => ({
          id: 'comment_1',
          post: { workspaceId: 'ws_1', deletedAt: null },
        }),
      },
      vote: {
        upsert: async (args: {
          where: {
            userId_postId?: { userId: string; postId: string };
            userId_commentId?: { userId: string; commentId: string };
          };
          create: { value: number };
        }) => {
          if (args.where.userId_postId) {
            postVotes.set(args.where.userId_postId.userId, args.create.value);
          } else if (args.where.userId_commentId) {
            commentVotes.set(
              args.where.userId_commentId.userId,
              args.create.value,
            );
          }
          return { id: 'vote_1' };
        },
        deleteMany: async (args: {
          where: { userId: string; postId?: string; commentId?: string };
        }) => {
          if (args.where.postId) {
            const existed = postVotes.delete(args.where.userId);
            return { count: existed ? 1 : 0 };
          }
          const existed = commentVotes.delete(args.where.userId);
          return { count: existed ? 1 : 0 };
        },
        aggregate: async (args: {
          where: { postId?: string; commentId?: string };
        }) => {
          const map = args.where.postId ? postVotes : commentVotes;
          const sum = [...map.values()].reduce((acc, v) => acc + v, 0);
          return { _sum: { value: map.size === 0 ? null : sum } };
        },
        findUnique: async (args: {
          where: {
            userId_postId?: { userId: string; postId: string };
            userId_commentId?: { userId: string; commentId: string };
          };
        }) => {
          if (args.where.userId_postId) {
            const val = postVotes.get(args.where.userId_postId.userId);
            return val !== undefined ? { value: val } : null;
          }
          if (args.where.userId_commentId) {
            const val = commentVotes.get(args.where.userId_commentId.userId);
            return val !== undefined ? { value: val } : null;
          }
          return null;
        },
      },
    } as unknown as PrismaService;

    const votesService = new VotesService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );

    // 1. Create UP vote on post (other_user=+1, user_1=+1 => score=2)
    const postUp = await votesService.votePost('post_1', 'user_1', 'UP');
    assert.deepEqual(postUp, { postId: 'post_1', score: 2, viewerVote: 'UP' });

    // 2. Change to DOWN vote on post (other_user=+1, user_1=-1 => score=0)
    const postDown = await votesService.votePost('post_1', 'user_1', 'DOWN');
    assert.deepEqual(postDown, {
      postId: 'post_1',
      score: 0,
      viewerVote: 'DOWN',
    });

    // 3. Remove vote on post (other_user=+1 => score=1, viewerVote=null)
    const postRemoved = await votesService.removePostVote('post_1', 'user_1');
    assert.deepEqual(postRemoved, {
      deleted: true,
      postId: 'post_1',
      score: 1,
      viewerVote: null,
    });

    // 4. Comment vote create -> change -> remove
    const commentDown = await votesService.voteComment(
      'comment_1',
      'user_1',
      'DOWN',
    );
    assert.deepEqual(commentDown, {
      commentId: 'comment_1',
      score: -1,
      viewerVote: 'DOWN',
    });

    const commentRemoved = await votesService.removeCommentVote(
      'comment_1',
      'user_1',
    );
    assert.deepEqual(commentRemoved, {
      deleted: true,
      commentId: 'comment_1',
      score: 0,
      viewerVote: null,
    });
  });

  it('restricts tag management to ADMIN/MOD workspace members', async () => {
    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
    } as unknown as PrismaService;

    const taxonomyService = new TaxonomyService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );

    await assert.rejects(
      () =>
        taxonomyService.createTag('ws_1', 'user_1', {
          name: 'Release',
          slug: 'release',
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );
  });

  it('rejects attaching a file uploaded by another user when creating a post', async () => {
    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      category: {
        findFirst: async () => ({ id: 'cat_1' }),
      },
      fileObject: {
        findMany: async () => [
          {
            id: 'file_1',
            workspaceId: 'ws_1',
            uploaderId: 'other_user',
            status: 'READY',
            postId: null,
            messageId: null,
          },
        ],
      },
    } as unknown as PrismaService;

    const membershipService = new MembershipService(mockPrisma);
    const postsService = new PostsService(
      mockPrisma,
      membershipService,
      new VotesService(mockPrisma, membershipService),
    );

    await assert.rejects(
      () =>
        postsService.createPost('ws_1', 'user_1', {
          title: 'Post with stolen attachment',
          contentMd: 'Body',
          categoryId: 'cat_1',
          attachmentIds: ['file_1'],
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );
  });
});
