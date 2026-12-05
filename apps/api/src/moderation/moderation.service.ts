import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type {
  ModerationActionType,
  ModerationTargetType,
} from '../generated/prisma/client';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { CreateReportDto } from './dto/create-report.dto';
import { ListReportsQueryDto } from './dto/list-reports-query.dto';
import { ResolveReportDto } from './dto/resolve-report.dto';
import type { PaginationQueryDto } from '../forum/dto/pagination-query.dto';

const REPORT_INCLUDE = {
  reporter: {
    select: { id: true, username: true, displayName: true },
  },
  post: {
    select: { id: true, title: true, authorId: true, deletedAt: true },
  },
  comment: {
    select: { id: true, postId: true, body: true, authorId: true, deletedAt: true },
  },
  message: {
    select: { id: true, roomId: true, body: true, authorId: true, deletedAt: true },
  },
  targetUser: {
    select: { id: true, username: true, displayName: true, deletedAt: true },
  },
} as const;

@Injectable()
export class ModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    @Optional() private readonly jobsService?: JobsService,
  ) {}

  async createReport(
    workspaceId: string,
    reporterId: string,
    dto: CreateReportDto,
  ) {
    await this.membershipService.requireWorkspaceMember(workspaceId, reporterId);

    await this.assertTargetInWorkspace(
      workspaceId,
      reporterId,
      dto.targetType,
      dto.targetId,
    );

    const targetFilter = this.targetWhereField(dto.targetType, dto.targetId);

    const existingOpen = await this.prisma.report.findFirst({
      where: {
        workspaceId,
        reporterId,
        status: { in: ['OPEN', 'UNDER_REVIEW'] },
        ...targetFilter,
      },
      select: { id: true },
    });

    if (existingOpen) {
      throw new ConflictException('You already have an open report for this target');
    }

    return this.prisma.report.create({
      data: {
        workspaceId,
        reporterId,
        reason: dto.reason,
        details: dto.details ?? null,
        status: 'OPEN',
        ...targetFilter,
      },
      include: REPORT_INCLUDE,
    });
  }

  async listModerationQueue(
    workspaceId: string,
    actorId: string,
    query: ListReportsQueryDto,
  ) {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      actorId,
    );
    this.membershipService.assertModerator(membership.role);

    const where = {
      workspaceId,
      ...(query.status
        ? { status: query.status }
        : { status: { in: ['OPEN' as const, 'UNDER_REVIEW' as const] } }),
    };

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.report.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        include: REPORT_INCLUDE,
      }),
      this.prisma.report.count({ where }),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async resolveReport(
    workspaceId: string,
    reportId: string,
    actorId: string,
    dto: ResolveReportDto,
  ) {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      actorId,
    );
    this.membershipService.assertModerator(membership.role);

    const report = await this.prisma.report.findFirst({
      where: { id: reportId, workspaceId },
      select: {
        id: true,
        workspaceId: true,
        status: true,
        postId: true,
        commentId: true,
        messageId: true,
        targetUserId: true,
      },
    });

    if (!report) {
      throw new NotFoundException('Report not found');
    }

    if (report.status !== 'OPEN' && report.status !== 'UNDER_REVIEW') {
      throw new BadRequestException('Report is already closed');
    }

    if (
      dto.resolution === 'DISMISSED' &&
      dto.actionType !== 'DISMISS_REPORT'
    ) {
      throw new BadRequestException(
        'DISMISSED resolution requires DISMISS_REPORT actionType',
      );
    }

    if (
      dto.resolution === 'RESOLVED' &&
      dto.actionType === 'DISMISS_REPORT'
    ) {
      throw new BadRequestException(
        'RESOLVED resolution cannot use DISMISS_REPORT actionType',
      );
    }

    const { targetType, targetId } = this.extractReportTarget(report);
    this.assertSupportedActionForTarget(dto.actionType, targetType);

    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;

    const result = await this.prisma.$transaction(async (tx) => {
      await this.applyModerationEffect(
        tx,
        dto.actionType,
        targetType,
        targetId,
      );

      const updatedReport = await tx.report.update({
        where: { id: report.id },
        data: { status: dto.resolution },
        include: REPORT_INCLUDE,
      });

      const moderationAction = await tx.moderationAction.create({
        data: {
          workspaceId,
          actorId,
          reportId: report.id,
          actionType: dto.actionType,
          targetType,
          targetId,
          reason: dto.reason ?? null,
          expiresAt,
        },
      });

      return { report: updatedReport, moderationAction };
    });

    if (
      (dto.actionType === 'HIDE' || dto.actionType === 'DELETE') &&
      (targetType === 'POST' || targetType === 'COMMENT')
    ) {
      await this.jobsService?.enqueueSearchIndex({
        kind: targetType,
        entityId: targetId,
      });
    }

    return result;
  }

  async listModerationActions(
    workspaceId: string,
    actorId: string,
    query: PaginationQueryDto,
  ) {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      actorId,
    );
    this.membershipService.assertModerator(membership.role);

    const where = { workspaceId };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.moderationAction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        include: {
          actor: {
            select: { id: true, username: true, displayName: true },
          },
        },
      }),
      this.prisma.moderationAction.count({ where }),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  private async assertTargetInWorkspace(
    workspaceId: string,
    reporterId: string,
    targetType: ModerationTargetType,
    targetId: string,
  ): Promise<void> {
    if (targetType === 'POST') {
      const post = await this.prisma.post.findFirst({
        where: { id: targetId, workspaceId, deletedAt: null },
        select: { id: true },
      });
      if (!post) {
        throw new NotFoundException('Target post not found in this workspace');
      }
      return;
    }

    if (targetType === 'COMMENT') {
      const comment = await this.prisma.comment.findFirst({
        where: {
          id: targetId,
          deletedAt: null,
          post: { workspaceId, deletedAt: null },
        },
        select: { id: true },
      });
      if (!comment) {
        throw new NotFoundException(
          'Target comment not found in this workspace',
        );
      }
      return;
    }

    if (targetType === 'MESSAGE') {
      const message = await this.prisma.message.findFirst({
        where: {
          id: targetId,
          deletedAt: null,
          room: { workspaceId },
        },
        select: {
          id: true,
          room: { select: { id: true, type: true } },
        },
      });
      if (!message) {
        throw new NotFoundException(
          'Target message not found in this workspace',
        );
      }

      if (
        message.room.type === 'PRIVATE_CHANNEL' ||
        message.room.type === 'DM'
      ) {
        const participant = await this.prisma.roomParticipant.findUnique({
          where: {
            roomId_userId: { roomId: message.room.id, userId: reporterId },
          },
          select: { id: true },
        });
        if (!participant) {
          throw new NotFoundException(
            'Target message not found in this workspace',
          );
        }
      }
      return;
    }

    if (targetId === reporterId) {
      throw new BadRequestException('Cannot report yourself');
    }

    const targetMembership = await this.prisma.workspaceMembership.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: targetId },
      },
      select: {
        user: { select: { deletedAt: true } },
      },
    });

    if (!targetMembership || targetMembership.user.deletedAt !== null) {
      throw new NotFoundException('Target user not found in this workspace');
    }
  }

  private targetWhereField(
    targetType: ModerationTargetType,
    targetId: string,
  ): {
    postId?: string;
    commentId?: string;
    messageId?: string;
    targetUserId?: string;
  } {
    switch (targetType) {
      case 'POST':
        return { postId: targetId };
      case 'COMMENT':
        return { commentId: targetId };
      case 'MESSAGE':
        return { messageId: targetId };
      case 'USER':
        return { targetUserId: targetId };
    }
  }

  private extractReportTarget(report: {
    postId: string | null;
    commentId: string | null;
    messageId: string | null;
    targetUserId: string | null;
  }): { targetType: ModerationTargetType; targetId: string } {
    if (report.postId) return { targetType: 'POST', targetId: report.postId };
    if (report.commentId)
      return { targetType: 'COMMENT', targetId: report.commentId };
    if (report.messageId)
      return { targetType: 'MESSAGE', targetId: report.messageId };
    if (report.targetUserId)
      return { targetType: 'USER', targetId: report.targetUserId };
    throw new BadRequestException('Report has no valid target');
  }

  private assertSupportedActionForTarget(
    actionType: ModerationActionType,
    targetType: ModerationTargetType,
  ): void {
    if (actionType === 'DISMISS_REPORT') {
      return;
    }

    if (actionType === 'LOCK' || actionType === 'UNLOCK') {
      if (targetType !== 'POST') {
        throw new BadRequestException(
          `${actionType} is only supported on POST targets`,
        );
      }
      return;
    }

    if (actionType === 'HIDE' || actionType === 'DELETE') {
      if (targetType === 'USER') {
        throw new BadRequestException(
          `${actionType} is only supported on content targets (POST, COMMENT, MESSAGE)`,
        );
      }
      return;
    }

    // WARN, MUTE, BAN, UNBAN are not yet enforced on users and are rejected
    throw new BadRequestException(
      `${actionType} is not currently supported for report resolution`,
    );
  }

  private async applyModerationEffect(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    actionType: ModerationActionType,
    targetType: ModerationTargetType,
    targetId: string,
  ): Promise<void> {
    if (actionType === 'HIDE' || actionType === 'DELETE') {
      const deletedAt = new Date();
      if (targetType === 'POST') {
        await tx.post.update({ where: { id: targetId }, data: { deletedAt } });
      } else if (targetType === 'COMMENT') {
        await tx.comment.update({
          where: { id: targetId },
          data: { deletedAt },
        });
      } else if (targetType === 'MESSAGE') {
        await tx.message.update({
          where: { id: targetId },
          data: { deletedAt },
        });
      }
      return;
    }

    if (
      (actionType === 'LOCK' || actionType === 'UNLOCK') &&
      targetType === 'POST'
    ) {
      await tx.post.update({
        where: { id: targetId },
        data: { isLocked: actionType === 'LOCK' },
      });
    }
  }
}
