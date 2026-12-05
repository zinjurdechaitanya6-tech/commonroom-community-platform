import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { CreatePostDto } from './dto/create-post.dto';
import { ListPostsQueryDto } from './dto/list-posts-query.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import type { VoteDirection } from './dto/vote.dto';
import { type VoteSummary, VotesService } from './votes.service';

const POST_INCLUDE = {
  category: {
    select: { id: true, name: true, slug: true },
  },
  author: {
    select: { id: true, username: true, displayName: true, avatarKey: true },
  },
  tags: {
    select: {
      tag: {
        select: { id: true, name: true, slug: true },
      },
    },
  },
  attachments: {
    select: {
      id: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      storageKey: true,
      status: true,
    },
  },
  _count: {
    select: {
      comments: { where: { deletedAt: null } },
      votes: true,
    },
  },
} as const;

type PostWithRelations = {
  id: string;
  workspaceId: string;
  categoryId: string;
  authorId: string | null;
  title: string;
  body: string;
  isPinned: boolean;
  isLocked: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  category: { id: string; name: string; slug: string };
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
  tags: Array<{ tag: { id: string; name: string; slug: string } }>;
  attachments?: Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    storageKey: string;
    status: string;
  }>;
  _count: { comments: number; votes: number };
};

export interface PostResponse {
  id: string;
  workspaceId: string;
  categoryId: string;
  authorId: string | null;
  title: string;
  contentMd: string;
  isPinned: boolean;
  isLocked: boolean;
  createdAt: Date;
  updatedAt: Date;
  category: { id: string; name: string; slug: string };
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
  tags: Array<{ id: string; name: string; slug: string }>;
  attachments: Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    storageKey: string;
    status: string;
  }>;
  score: number;
  viewerVote: VoteDirection | null;
  counts: { comments: number; votes: number };
}

@Injectable()
export class PostsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    private readonly votesService: VotesService,
    @Optional() private readonly jobsService?: JobsService,
  ) {}

  async listWorkspacePosts(
    workspaceId: string,
    userId: string,
    query: ListPostsQueryDto,
  ) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    const where = {
      workspaceId,
      deletedAt: null,
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.tagId
        ? { tags: { some: { tagId: query.tagId } } }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const [rows, total] = await Promise.all([
      this.prisma.post.findMany({
        where,
        orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: query.limit,
        include: POST_INCLUDE,
      }),
      this.prisma.post.count({ where }),
    ]);

    const voteSummaries = await this.votesService.getPostVoteSummaries(
      rows.map((r) => r.id),
      userId,
    );

    return {
      items: rows.map((row) =>
        this.mapPost(
          row as unknown as PostWithRelations,
          voteSummaries.get(row.id),
        ),
      ),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async getPostById(postId: string, userId: string): Promise<PostResponse> {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, deletedAt: null },
      include: POST_INCLUDE,
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    await this.membershipService.requireResourceMember(
      post.workspaceId,
      userId,
      'Post not found',
    );

    const voteSummaries = await this.votesService.getPostVoteSummaries(
      [post.id],
      userId,
    );

    return this.mapPost(
      post as unknown as PostWithRelations,
      voteSummaries.get(post.id),
    );
  }

  async createPost(
    workspaceId: string,
    userId: string,
    dto: CreatePostDto,
  ): Promise<PostResponse> {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    await this.assertWorkspaceCategory(workspaceId, dto.categoryId);
    const uniqueTagIds = await this.assertWorkspaceTags(
      workspaceId,
      dto.tagIds ?? [],
    );
    const uniqueAttachmentIds = [...new Set(dto.attachmentIds ?? [])];

    if (uniqueAttachmentIds.length > 0) {
      const files = await this.prisma.fileObject.findMany({
        where: { id: { in: uniqueAttachmentIds } },
        select: {
          id: true,
          workspaceId: true,
          uploaderId: true,
          status: true,
          postId: true,
          messageId: true,
        },
      });
      if (files.length !== uniqueAttachmentIds.length) {
        throw new BadRequestException('One or more attachments were not found');
      }
      for (const file of files) {
        if (file.uploaderId !== userId) {
          throw new ForbiddenException(
            'You can only attach files that you uploaded',
          );
        }
        if (
          file.workspaceId !== workspaceId ||
          file.status !== 'READY' ||
          file.postId !== null ||
          file.messageId !== null
        ) {
          throw new BadRequestException(
            'Attachments must be READY, unattached, and belong to this workspace',
          );
        }
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const post = await tx.post.create({
        data: {
          workspaceId,
          categoryId: dto.categoryId,
          authorId: userId,
          title: dto.title,
          body: dto.contentMd,
          ...(uniqueTagIds.length > 0
            ? {
                tags: {
                  create: uniqueTagIds.map((tagId) => ({ tagId })),
                },
              }
            : {}),
        },
        select: { id: true },
      });

      if (uniqueAttachmentIds.length > 0) {
        const updated = await tx.fileObject.updateMany({
          where: {
            id: { in: uniqueAttachmentIds },
            workspaceId,
            uploaderId: userId,
            status: 'READY',
            postId: null,
            messageId: null,
          },
          data: { postId: post.id },
        });

        if (updated.count !== uniqueAttachmentIds.length) {
          throw new BadRequestException(
            'Unable to attach one or more files to this post',
          );
        }
      }

      return tx.post.findUniqueOrThrow({
        where: { id: post.id },
        include: POST_INCLUDE,
      });
    });

    await Promise.all([
      this.jobsService?.enqueueSearchIndex({
        kind: 'POST',
        entityId: created.id,
      }),
      this.jobsService?.enqueueNotification({
        kind: 'POST_CREATED',
        postId: created.id,
        workspaceId,
        actorId: userId,
      }),
      this.jobsService?.enqueueWebhookDelivery({
        workspaceId,
        eventType: 'POST_CREATED',
        eventId: created.id,
        payload: {
          postId: created.id,
          categoryId: created.categoryId,
          authorId: created.authorId,
          title: created.title,
          createdAt: created.createdAt.toISOString(),
        },
      }),
    ]);

    return this.mapPost(created as unknown as PostWithRelations, {
      score: 0,
      viewerVote: null,
    });
  }

  async updatePost(
    postId: string,
    userId: string,
    dto: UpdatePostDto,
  ): Promise<PostResponse> {
    const existing = await this.prisma.post.findFirst({
      where: { id: postId, deletedAt: null },
      select: { id: true, workspaceId: true, authorId: true },
    });

    if (!existing) {
      throw new NotFoundException('Post not found');
    }

    const membership = await this.membershipService.requireResourceMember(
      existing.workspaceId,
      userId,
      'Post not found',
    );

    this.membershipService.assertAuthorOrModerator(
      existing.authorId,
      userId,
      membership.role,
    );

    if (dto.categoryId !== undefined) {
      await this.assertWorkspaceCategory(existing.workspaceId, dto.categoryId);
    }

    const uniqueTagIds =
      dto.tagIds !== undefined
        ? await this.assertWorkspaceTags(existing.workspaceId, dto.tagIds)
        : undefined;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (uniqueTagIds !== undefined) {
        await tx.postTag.deleteMany({ where: { postId: existing.id } });
        if (uniqueTagIds.length > 0) {
          await tx.postTag.createMany({
            data: uniqueTagIds.map((tagId) => ({
              postId: existing.id,
              tagId,
            })),
          });
        }
      }

      return tx.post.update({
        where: { id: existing.id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.contentMd !== undefined ? { body: dto.contentMd } : {}),
          ...(dto.categoryId !== undefined
            ? { categoryId: dto.categoryId }
            : {}),
        },
        include: POST_INCLUDE,
      });
    });

    const voteSummaries = await this.votesService.getPostVoteSummaries(
      [updated.id],
      userId,
    );

    await this.jobsService?.enqueueSearchIndex({
      kind: 'POST',
      entityId: updated.id,
    });

    return this.mapPost(
      updated as unknown as PostWithRelations,
      voteSummaries.get(updated.id),
    );
  }

  async softDeletePost(
    postId: string,
    userId: string,
  ): Promise<{ deleted: true; id: string }> {
    const existing = await this.prisma.post.findFirst({
      where: { id: postId, deletedAt: null },
      select: { id: true, workspaceId: true, authorId: true },
    });

    if (!existing) {
      throw new NotFoundException('Post not found');
    }

    const membership = await this.membershipService.requireResourceMember(
      existing.workspaceId,
      userId,
      'Post not found',
    );

    this.membershipService.assertAuthorOrModerator(
      existing.authorId,
      userId,
      membership.role,
    );

    await this.prisma.post.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    });

    await this.jobsService?.enqueueSearchIndex({
      kind: 'POST',
      entityId: existing.id,
    });

    return { deleted: true, id: existing.id };
  }

  private async assertWorkspaceCategory(
    workspaceId: string,
    categoryId: string,
  ): Promise<void> {
    const category = await this.prisma.category.findFirst({
      where: { id: categoryId, workspaceId },
      select: { id: true },
    });
    if (!category) {
      throw new BadRequestException('Invalid category for this workspace');
    }
  }

  private async assertWorkspaceTags(
    workspaceId: string,
    tagIds: string[],
  ): Promise<string[]> {
    const uniqueTagIds = [...new Set(tagIds)];
    if (uniqueTagIds.length === 0) {
      return [];
    }

    const tags = await this.prisma.tag.findMany({
      where: {
        id: { in: uniqueTagIds },
        workspaceId,
      },
      select: { id: true },
    });

    if (tags.length !== uniqueTagIds.length) {
      throw new BadRequestException(
        'One or more tags do not belong to this workspace',
      );
    }

    return uniqueTagIds;
  }

  private mapPost(
    post: PostWithRelations,
    voteSummary: VoteSummary = { score: 0, viewerVote: null },
  ): PostResponse {
    return {
      id: post.id,
      workspaceId: post.workspaceId,
      categoryId: post.categoryId,
      authorId: post.authorId,
      title: post.title,
      contentMd: post.body,
      isPinned: post.isPinned,
      isLocked: post.isLocked,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      category: post.category,
      author: post.author,
      tags: post.tags.map((entry) => entry.tag),
      attachments: post.attachments ?? [],
      score: voteSummary.score,
      viewerVote: voteSummary.viewerVote,
      counts: {
        comments: post._count.comments,
        votes: post._count.votes,
      },
    };
  }
}
