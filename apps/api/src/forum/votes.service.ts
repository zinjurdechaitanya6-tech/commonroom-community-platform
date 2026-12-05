import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import type { VoteDirection } from './dto/vote.dto';

export interface VoteSummary {
  score: number;
  viewerVote: VoteDirection | null;
}

export interface PostVoteResponse extends VoteSummary {
  postId: string;
}

export interface PostVoteRemoveResponse extends PostVoteResponse {
  deleted: boolean;
}

export interface CommentVoteResponse extends VoteSummary {
  commentId: string;
}

export interface CommentVoteRemoveResponse extends CommentVoteResponse {
  deleted: boolean;
}

@Injectable()
export class VotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
  ) {}

  async votePost(
    postId: string,
    userId: string,
    direction: VoteDirection,
  ): Promise<PostVoteResponse> {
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

    const value = this.mapDirectionToValue(direction);

    await this.prisma.vote.upsert({
      where: {
        userId_postId: { userId, postId: post.id },
      },
      create: {
        userId,
        postId: post.id,
        value,
      },
      update: {
        value,
      },
    });

    const summary = await this.getPostVoteSummary(post.id, userId);
    return {
      postId: post.id,
      ...summary,
    };
  }

  async removePostVote(
    postId: string,
    userId: string,
  ): Promise<PostVoteRemoveResponse> {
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

    const result = await this.prisma.vote.deleteMany({
      where: { userId, postId: post.id },
    });

    const summary = await this.getPostVoteSummary(post.id, userId);
    return {
      deleted: result.count > 0,
      postId: post.id,
      ...summary,
    };
  }

  async voteComment(
    commentId: string,
    userId: string,
    direction: VoteDirection,
  ): Promise<CommentVoteResponse> {
    const comment = await this.prisma.comment.findFirst({
      where: { id: commentId, deletedAt: null },
      select: {
        id: true,
        post: { select: { workspaceId: true, deletedAt: true } },
      },
    });

    if (!comment || comment.post.deletedAt !== null) {
      throw new NotFoundException('Comment not found');
    }

    await this.membershipService.requireResourceMember(
      comment.post.workspaceId,
      userId,
      'Comment not found',
    );

    const value = this.mapDirectionToValue(direction);

    await this.prisma.vote.upsert({
      where: {
        userId_commentId: { userId, commentId: comment.id },
      },
      create: {
        userId,
        commentId: comment.id,
        value,
      },
      update: {
        value,
      },
    });

    const summary = await this.getCommentVoteSummary(comment.id, userId);
    return {
      commentId: comment.id,
      ...summary,
    };
  }

  async removeCommentVote(
    commentId: string,
    userId: string,
  ): Promise<CommentVoteRemoveResponse> {
    const comment = await this.prisma.comment.findFirst({
      where: { id: commentId, deletedAt: null },
      select: {
        id: true,
        post: { select: { workspaceId: true, deletedAt: true } },
      },
    });

    if (!comment || comment.post.deletedAt !== null) {
      throw new NotFoundException('Comment not found');
    }

    await this.membershipService.requireResourceMember(
      comment.post.workspaceId,
      userId,
      'Comment not found',
    );

    const result = await this.prisma.vote.deleteMany({
      where: { userId, commentId: comment.id },
    });

    const summary = await this.getCommentVoteSummary(comment.id, userId);
    return {
      deleted: result.count > 0,
      commentId: comment.id,
      ...summary,
    };
  }

  async getPostVoteSummaries(
    postIds: string[],
    userId: string,
  ): Promise<Map<string, VoteSummary>> {
    const map = new Map<string, VoteSummary>();
    if (postIds.length === 0) {
      return map;
    }

    for (const id of postIds) {
      map.set(id, { score: 0, viewerVote: null });
    }

    const [sums, viewerVotes] = await Promise.all([
      this.prisma.vote.groupBy({
        by: ['postId'],
        where: { postId: { in: postIds } },
        _sum: { value: true },
      }),
      this.prisma.vote.findMany({
        where: { userId, postId: { in: postIds } },
        select: { postId: true, value: true },
      }),
    ]);

    for (const row of sums) {
      if (row.postId) {
        const entry = map.get(row.postId);
        if (entry) {
          entry.score = row._sum.value ?? 0;
        }
      }
    }

    for (const vote of viewerVotes) {
      if (vote.postId) {
        const entry = map.get(vote.postId);
        if (entry) {
          entry.viewerVote = this.mapValueToDirection(vote.value);
        }
      }
    }

    return map;
  }

  async getCommentVoteSummaries(
    commentIds: string[],
    userId: string,
  ): Promise<Map<string, VoteSummary>> {
    const map = new Map<string, VoteSummary>();
    if (commentIds.length === 0) {
      return map;
    }

    for (const id of commentIds) {
      map.set(id, { score: 0, viewerVote: null });
    }

    const [sums, viewerVotes] = await Promise.all([
      this.prisma.vote.groupBy({
        by: ['commentId'],
        where: { commentId: { in: commentIds } },
        _sum: { value: true },
      }),
      this.prisma.vote.findMany({
        where: { userId, commentId: { in: commentIds } },
        select: { commentId: true, value: true },
      }),
    ]);

    for (const row of sums) {
      if (row.commentId) {
        const entry = map.get(row.commentId);
        if (entry) {
          entry.score = row._sum.value ?? 0;
        }
      }
    }

    for (const vote of viewerVotes) {
      if (vote.commentId) {
        const entry = map.get(vote.commentId);
        if (entry) {
          entry.viewerVote = this.mapValueToDirection(vote.value);
        }
      }
    }

    return map;
  }

  private async getPostVoteSummary(
    postId: string,
    userId: string,
  ): Promise<VoteSummary> {
    const [agg, viewerVote] = await Promise.all([
      this.prisma.vote.aggregate({
        where: { postId },
        _sum: { value: true },
      }),
      this.prisma.vote.findUnique({
        where: { userId_postId: { userId, postId } },
        select: { value: true },
      }),
    ]);

    return {
      score: agg._sum.value ?? 0,
      viewerVote: viewerVote ? this.mapValueToDirection(viewerVote.value) : null,
    };
  }

  private async getCommentVoteSummary(
    commentId: string,
    userId: string,
  ): Promise<VoteSummary> {
    const [agg, viewerVote] = await Promise.all([
      this.prisma.vote.aggregate({
        where: { commentId },
        _sum: { value: true },
      }),
      this.prisma.vote.findUnique({
        where: { userId_commentId: { userId, commentId } },
        select: { value: true },
      }),
    ]);

    return {
      score: agg._sum.value ?? 0,
      viewerVote: viewerVote ? this.mapValueToDirection(viewerVote.value) : null,
    };
  }

  private mapDirectionToValue(direction: VoteDirection): 1 | -1 {
    return direction === 'UP' ? 1 : -1;
  }

  private mapValueToDirection(value: number): VoteDirection | null {
    if (value === 1) return 'UP';
    if (value === -1) return 'DOWN';
    return null;
  }
}
