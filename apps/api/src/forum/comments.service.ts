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
import { CreateCommentDto } from './dto/create-comment.dto';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { UpdateCommentDto } from './dto/update-comment.dto';
import type { VoteDirection } from './dto/vote.dto';
import { type VoteSummary, VotesService } from './votes.service';

const COMMENT_INCLUDE = {
  author: {
    select: { id: true, username: true, displayName: true, avatarKey: true },
  },
  _count: {
    select: {
      replies: { where: { deletedAt: null } },
      votes: true,
    },
  },
} as const;

type CommentWithRelations = {
  id: string;
  postId: string;
  authorId: string | null;
  parentId: string | null;
  body: string;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
  _count: { replies: number; votes: number };
};

export interface CommentResponse {
  id: string;
  postId: string;
  authorId: string | null;
  parentId: string | null;
  body: string;
  createdAt: Date;
  updatedAt: Date;
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
  score: number;
  viewerVote: VoteDirection | null;
  counts: { replies: number; votes: number };
}

@Injectable()
export class CommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    private readonly votesService: VotesService,
    @Optional() private readonly jobsService?: JobsService,
  ) {}

  async listPostComments(
    postId: string,
    userId: string,
    query: PaginationQueryDto,
  ) {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, deletedAt: null },
      select: { id: true, workspaceId: true },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    await this.membershipService.requireResourceMember(
      post.workspaceId,
      userId,
      'Post not found',
    );

    const where = { postId, deletedAt: null };
    const skip = (query.page - 1) * query.limit;

    const [rows, total] = await Promise.all([
      this.prisma.comment.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip,
        take: query.limit,
        include: COMMENT_INCLUDE,
      }),
      this.prisma.comment.count({ where }),
    ]);

    const voteSummaries = await this.votesService.getCommentVoteSummaries(
      rows.map((r) => r.id),
      userId,
    );

    return {
      items: rows.map((row) =>
        this.mapComment(
          row as unknown as CommentWithRelations,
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

  async createComment(
    postId: string,
    userId: string,
    dto: CreateCommentDto,
  ) {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, deletedAt: null },
      select: { id: true, workspaceId: true, isLocked: true },
    });

    if (!post) {
      throw new NotFoundException('Post not found');
    }

    const membership = await this.membershipService.requireResourceMember(
      post.workspaceId,
      userId,
      'Post not found',
    );

    if (post.isLocked && !this.membershipService.isModerator(membership.role)) {
      throw new ForbiddenException('Post is locked');
    }

    if (dto.parentId !== undefined) {
      const parent = await this.prisma.comment.findFirst({
        where: { id: dto.parentId, deletedAt: null },
        select: { id: true, postId: true },
      });

      if (!parent || parent.postId !== post.id) {
        throw new BadRequestException(
          'Parent comment must belong to the same post',
        );
      }
    }

    const created = await this.prisma.comment.create({
      data: {
        postId: post.id,
        authorId: userId,
        parentId: dto.parentId ?? null,
        body: dto.body,
      },
      include: COMMENT_INCLUDE,
    });

    await Promise.all([
      this.jobsService?.enqueueSearchIndex({
        kind: 'COMMENT',
        entityId: created.id,
      }),
      this.jobsService?.enqueueNotification({
        kind: 'COMMENT_CREATED',
        commentId: created.id,
        postId: post.id,
        workspaceId: post.workspaceId,
        actorId: userId,
      }),
    ]);

    return this.mapComment(created as unknown as CommentWithRelations, {
      score: 0,
      viewerVote: null,
    });
  }

  async updateComment(
    commentId: string,
    userId: string,
    dto: UpdateCommentDto,
  ) {
    const comment = await this.prisma.comment.findFirst({
      where: { id: commentId, deletedAt: null },
      select: {
        id: true,
        authorId: true,
        post: {
          select: { id: true, workspaceId: true, deletedAt: true },
        },
      },
    });

    if (!comment || comment.post.deletedAt !== null) {
      throw new NotFoundException('Comment not found');
    }

    const membership = await this.membershipService.requireResourceMember(
      comment.post.workspaceId,
      userId,
      'Comment not found',
    );

    this.membershipService.assertAuthorOrModerator(
      comment.authorId,
      userId,
      membership.role,
    );

    const updated = await this.prisma.comment.update({
      where: { id: comment.id },
      data: { body: dto.body },
      include: COMMENT_INCLUDE,
    });

    const voteSummaries = await this.votesService.getCommentVoteSummaries(
      [updated.id],
      userId,
    );

    await this.jobsService?.enqueueSearchIndex({
      kind: 'COMMENT',
      entityId: updated.id,
    });

    return this.mapComment(
      updated as unknown as CommentWithRelations,
      voteSummaries.get(updated.id),
    );
  }

  async softDeleteComment(
    commentId: string,
    userId: string,
  ): Promise<{ deleted: true; id: string }> {
    const comment = await this.prisma.comment.findFirst({
      where: { id: commentId, deletedAt: null },
      select: {
        id: true,
        authorId: true,
        post: {
          select: { id: true, workspaceId: true, deletedAt: true },
        },
      },
    });

    if (!comment || comment.post.deletedAt !== null) {
      throw new NotFoundException('Comment not found');
    }

    const membership = await this.membershipService.requireResourceMember(
      comment.post.workspaceId,
      userId,
      'Comment not found',
    );

    this.membershipService.assertAuthorOrModerator(
      comment.authorId,
      userId,
      membership.role,
    );

    await this.prisma.comment.update({
      where: { id: comment.id },
      data: { deletedAt: new Date() },
    });

    await this.jobsService?.enqueueSearchIndex({
      kind: 'COMMENT',
      entityId: comment.id,
    });

    return { deleted: true, id: comment.id };
  }

  private mapComment(
    comment: CommentWithRelations,
    voteSummary: VoteSummary = { score: 0, viewerVote: null },
  ): CommentResponse {
    return {
      id: comment.id,
      postId: comment.postId,
      authorId: comment.authorId,
      parentId: comment.parentId,
      body: comment.body,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      author: comment.author,
      score: voteSummary.score,
      viewerVote: voteSummary.viewerVote,
      counts: {
        replies: comment._count.replies,
        votes: comment._count.votes,
      },
    };
  }
}
