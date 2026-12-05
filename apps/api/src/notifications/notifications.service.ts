import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { NotificationType, Prisma } from '../generated/prisma/client';
import type { NotificationJobData } from '../jobs/job.types';
import { PrismaService } from '../prisma/prisma.service';
import { ListNotificationsQueryDto } from './dto/list-notifications-query.dto';
import {
  NotificationEmitterService,
  type NotificationPublisher,
} from './notification-emitter.service';

const MENTION_REGEX = /(?:^|[^a-zA-Z0-9_])@([a-z0-9_]{3,32})/gi;

export function extractMentionUsernames(text: string | null | undefined): string[] {
  if (!text) return [];
  const usernames = new Set<string>();
  let match: RegExpExecArray | null;
  MENTION_REGEX.lastIndex = 0;
  while ((match = MENTION_REGEX.exec(text)) !== null) {
    if (match[1]) {
      usernames.add(match[1].toLowerCase());
    }
  }
  return [...usernames];
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(NotificationEmitterService)
    private readonly publisher: NotificationPublisher,
  ) {}

  async listNotifications(userId: string, query: ListNotificationsQueryDto) {
    const where = {
      recipientId: userId,
      ...(query.unreadOnly ? { readAt: null } : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        include: {
          actor: {
            select: {
              id: true,
              username: true,
              displayName: true,
              avatarKey: true,
            },
          },
        },
      }),
      this.prisma.notification.count({ where }),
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

  async getUnreadCount(userId: string): Promise<{ unreadCount: number }> {
    const unreadCount = await this.prisma.notification.count({
      where: { recipientId: userId, readAt: null },
    });
    return { unreadCount };
  }

  async markAsRead(notificationId: string, userId: string) {
    const existing = await this.prisma.notification.findFirst({
      where: { id: notificationId, recipientId: userId },
      select: { id: true, readAt: true },
    });

    if (!existing) {
      throw new NotFoundException('Notification not found');
    }

    return this.prisma.notification.update({
      where: { id: existing.id },
      data: { readAt: existing.readAt ?? new Date() },
    });
  }

  async markAllAsRead(userId: string): Promise<{ updatedCount: number }> {
    const res = await this.prisma.notification.updateMany({
      where: { recipientId: userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updatedCount: res.count };
  }

  async processNotificationJob(data: NotificationJobData): Promise<void> {
    if (data.kind === 'POST_CREATED') {
      const post = await this.prisma.post.findFirst({
        where: { id: data.postId, deletedAt: null },
        select: { id: true, workspaceId: true, authorId: true, title: true, body: true },
      });
      if (!post) return;

      const usernames = extractMentionUsernames(post.body);
      const mentionedUsers = await this.resolveWorkspaceMentions(
        post.workspaceId,
        usernames,
        data.actorId,
      );

      for (const recipientId of mentionedUsers) {
        await this.createAndEmitOnce({
          workspaceId: post.workspaceId,
          recipientId,
          actorId: data.actorId,
          type: 'MENTION',
          entityType: 'POST',
          entityId: post.id,
          payload: { postId: post.id, title: post.title },
        });
      }
      return;
    }

    if (data.kind === 'COMMENT_CREATED') {
      const comment = await this.prisma.comment.findFirst({
        where: { id: data.commentId, deletedAt: null, post: { deletedAt: null } },
        select: {
          id: true,
          postId: true,
          parentId: true,
          body: true,
          post: { select: { workspaceId: true, authorId: true, title: true } },
          parent: { select: { authorId: true } },
        },
      });
      if (!comment) return;

      const notifiedReplyTargets = new Set<string>();

      // Parent comment author reply notification
      if (
        comment.parent?.authorId &&
        comment.parent.authorId !== data.actorId
      ) {
        notifiedReplyTargets.add(comment.parent.authorId);
        await this.createAndEmitOnce({
          workspaceId: comment.post.workspaceId,
          recipientId: comment.parent.authorId,
          actorId: data.actorId,
          type: 'COMMENT_REPLY',
          entityType: 'COMMENT',
          entityId: comment.id,
          payload: { postId: comment.postId, commentId: comment.id },
        });
      }

      // Post author reply notification (if not actor and not already notified as parent comment author)
      if (
        comment.post.authorId &&
        comment.post.authorId !== data.actorId &&
        !notifiedReplyTargets.has(comment.post.authorId)
      ) {
        notifiedReplyTargets.add(comment.post.authorId);
        await this.createAndEmitOnce({
          workspaceId: comment.post.workspaceId,
          recipientId: comment.post.authorId,
          actorId: data.actorId,
          type: 'POST_REPLY',
          entityType: 'COMMENT',
          entityId: comment.id,
          payload: { postId: comment.postId, commentId: comment.id },
        });
      }

      // @username mentions in comment body
      const usernames = extractMentionUsernames(comment.body);
      const mentionedUsers = await this.resolveWorkspaceMentions(
        comment.post.workspaceId,
        usernames,
        data.actorId,
      );

      for (const recipientId of mentionedUsers) {
        await this.createAndEmitOnce({
          workspaceId: comment.post.workspaceId,
          recipientId,
          actorId: data.actorId,
          type: 'MENTION',
          entityType: 'COMMENT',
          entityId: comment.id,
          payload: { postId: comment.postId, commentId: comment.id },
        });
      }
      return;
    }

    if (data.kind === 'MESSAGE_CREATED') {
      const message = await this.prisma.message.findFirst({
        where: { id: data.messageId, deletedAt: null },
        select: {
          id: true,
          roomId: true,
          body: true,
          room: {
            select: {
              id: true,
              workspaceId: true,
              type: true,
              participants: { select: { userId: true } },
            },
          },
        },
      });
      if (!message) return;

      // DM participant notifications (excluding actor)
      if (message.room.type === 'DM') {
        for (const participant of message.room.participants) {
          if (participant.userId === data.actorId) continue;
          await this.createAndEmitOnce({
            workspaceId: message.room.workspaceId,
            recipientId: participant.userId,
            actorId: data.actorId,
            type: 'DM_MESSAGE',
            entityType: 'MESSAGE',
            entityId: message.id,
            payload: { roomId: message.roomId, messageId: message.id },
          });
        }
      }

      // @username mentions in message body
      const usernames = extractMentionUsernames(message.body);
      if (usernames.length > 0) {
        const allowedParticipantIds =
          message.room.type === 'PRIVATE_CHANNEL' || message.room.type === 'DM'
            ? new Set(message.room.participants.map((p) => p.userId))
            : null;

        const mentionedUsers = await this.resolveWorkspaceMentions(
          message.room.workspaceId,
          usernames,
          data.actorId,
          allowedParticipantIds,
        );

        for (const recipientId of mentionedUsers) {
          await this.createAndEmitOnce({
            workspaceId: message.room.workspaceId,
            recipientId,
            actorId: data.actorId,
            type: 'MENTION',
            entityType: 'MESSAGE',
            entityId: message.id,
            payload: { roomId: message.roomId, messageId: message.id },
          });
        }
      }
    }
  }

  private async resolveWorkspaceMentions(
    workspaceId: string,
    usernames: string[],
    actorId: string,
    allowedParticipantIds: Set<string> | null = null,
  ): Promise<string[]> {
    if (usernames.length === 0) return [];

    const memberships = await this.prisma.workspaceMembership.findMany({
      where: {
        workspaceId,
        user: {
          username: { in: usernames },
          deletedAt: null,
        },
      },
      select: { userId: true },
    });

    return memberships
      .map((m) => m.userId)
      .filter((uid) => uid !== actorId)
      .filter((uid) => !allowedParticipantIds || allowedParticipantIds.has(uid));
  }

  private async createAndEmitOnce(input: {
    workspaceId: string;
    recipientId: string;
    actorId: string;
    type: NotificationType;
    entityType: string;
    entityId: string;
    payload: Prisma.InputJsonValue;
  }): Promise<void> {
    const idempotencyKey = `${input.type}:${input.recipientId}:${input.entityType}:${input.entityId}`;

    // Database-enforced idempotency: rely on unique idempotencyKey constraint
    // so concurrent BullMQ retries cannot create duplicate rows or emit twice.
    let created;
    try {
      created = await this.prisma.notification.create({
        data: {
          workspaceId: input.workspaceId,
          recipientId: input.recipientId,
          actorId: input.actorId,
          type: input.type,
          entityType: input.entityType,
          entityId: input.entityId,
          idempotencyKey,
          payload: input.payload,
        },
      });
    } catch (error: unknown) {
      if (this.isUniqueConstraintError(error)) {
        return;
      }
      throw error;
    }

    await this.publisher.emitNotification(input.recipientId, created);
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
