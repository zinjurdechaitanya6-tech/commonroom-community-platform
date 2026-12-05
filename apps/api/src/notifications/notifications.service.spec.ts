import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationPublisher } from './notification-emitter.service';
import {
  extractMentionUsernames,
  NotificationsService,
} from './notifications.service';

describe('NotificationsService', () => {
  it('extracts unique lowercase @username mentions', () => {
    const mentions = extractMentionUsernames(
      'Hey @Alice and @bob_2, cc @ALICE and email@example.com',
    );
    assert.deepEqual(mentions.sort(), ['alice', 'bob_2']);
  });

  it('notifies post/comment authors on replies and workspace @mentions excluding actor, with retry idempotency and persist-before-emit', async () => {
    const persisted: Array<{
      recipientId: string;
      type: string;
      entityType: string;
      entityId: string;
    }> = [];
    const emitted: Array<{ recipientId: string; order: string }> = [];
    const callOrder: string[] = [];

    const mockPrisma = {
      comment: {
        findFirst: async () => ({
          id: 'comment_1',
          postId: 'post_1',
          parentId: 'comment_parent',
          body: 'Thanks @bob and @charlie and @outsider',
          post: {
            workspaceId: 'ws_1',
            authorId: 'user_post_author',
            title: 'Post Title',
          },
          parent: { authorId: 'user_parent_author' },
        }),
      },
      workspaceMembership: {
        findMany: async () => [
          { userId: 'user_bob' },
          { userId: 'user_charlie' }, // actor! should be excluded
        ],
      },
      notification: {
        create: async ({
          data,
        }: {
          data: {
            recipientId: string;
            type: string;
            entityType: string;
            entityId: string;
            idempotencyKey: string;
          };
        }) => {
          if (
            persisted.some(
              (n) =>
                `${n.type}:${n.recipientId}:${n.entityType}:${n.entityId}` ===
                data.idempotencyKey,
            )
          ) {
            throw { code: 'P2002' };
          }
          callOrder.push(`db:${data.recipientId}:${data.type}`);
          persisted.push(data);
          return { id: `notif_${persisted.length}`, ...data };
        },
      },
    } as unknown as PrismaService;

    const mockPublisher: NotificationPublisher = {
      emitNotification: async (recipientId) => {
        callOrder.push(`emit:${recipientId}`);
        emitted.push({ recipientId, order: 'after-db' });
      },
    };

    const service = new NotificationsService(mockPrisma, mockPublisher);

    await service.processNotificationJob({
      kind: 'COMMENT_CREATED',
      commentId: 'comment_1',
      postId: 'post_1',
      workspaceId: 'ws_1',
      actorId: 'user_charlie',
    });

    assert.deepEqual(
      persisted.map((n) => ({ recipientId: n.recipientId, type: n.type })),
      [
        { recipientId: 'user_parent_author', type: 'COMMENT_REPLY' },
        { recipientId: 'user_post_author', type: 'POST_REPLY' },
        { recipientId: 'user_bob', type: 'MENTION' },
      ],
    );
    assert.equal(emitted.length, 3);
    assert.equal(callOrder[0], 'db:user_parent_author:COMMENT_REPLY');
    assert.equal(callOrder[1], 'emit:user_parent_author');

    // Retry same job -> idempotent, zero duplicate notifications or emits
    await service.processNotificationJob({
      kind: 'COMMENT_CREATED',
      commentId: 'comment_1',
      postId: 'post_1',
      workspaceId: 'ws_1',
      actorId: 'user_charlie',
    });
    assert.equal(persisted.length, 3);
    assert.equal(emitted.length, 3);
  });

  it('notifies other DM participants on DM messages excluding the actor and enforces idempotency under concurrent retries', async () => {
    const persisted: Array<{
      recipientId: string;
      type: string;
      idempotencyKey?: string;
    }> = [];
    const seenKeys = new Set<string>();
    const emitted: string[] = [];

    const mockPrisma = {
      message: {
        findFirst: async () => ({
          id: 'msg_1',
          roomId: 'room_dm',
          body: 'Hello there',
          room: {
            id: 'room_dm',
            workspaceId: 'ws_1',
            type: 'DM',
            participants: [{ userId: 'user_1' }, { userId: 'user_2' }],
          },
        }),
      },
      notification: {
        create: async ({
          data,
        }: {
          data: {
            recipientId: string;
            type: string;
            idempotencyKey: string;
          };
        }) => {
          // Simulate PostgreSQL UNIQUE constraint on idempotencyKey across concurrent callers
          if (seenKeys.has(data.idempotencyKey)) {
            throw { code: 'P2002' };
          }
          seenKeys.add(data.idempotencyKey);
          await Promise.resolve();
          persisted.push(data);
          return { id: 'notif_dm', ...data };
        },
      },
    } as unknown as PrismaService;

    const service = new NotificationsService(mockPrisma, {
      emitNotification: async (recipientId) => {
        emitted.push(recipientId);
      },
    });

    const job = {
      kind: 'MESSAGE_CREATED' as const,
      messageId: 'msg_1',
      roomId: 'room_dm',
      workspaceId: 'ws_1',
      actorId: 'user_1',
    };

    // Process the exact same job concurrently
    await Promise.all([
      service.processNotificationJob(job),
      service.processNotificationJob(job),
      service.processNotificationJob(job),
    ]);

    assert.deepEqual(
      persisted.map((n) => ({ recipientId: n.recipientId, type: n.type })),
      [{ recipientId: 'user_2', type: 'DM_MESSAGE' }],
    );
    assert.deepEqual(emitted, ['user_2']);
  });

  it('manages unread count and recipient-scoped mark-read state', async () => {
    const mockPrisma = {
      notification: {
        count: async () => 4,
        findFirst: async ({
          where,
        }: {
          where: { id: string; recipientId: string };
        }) =>
          where.id === 'n_1' && where.recipientId === 'user_1'
            ? { id: 'n_1', readAt: null }
            : null,
        update: async () => ({ id: 'n_1', readAt: new Date() }),
        updateMany: async () => ({ count: 4 }),
      },
    } as unknown as PrismaService;

    const service = new NotificationsService(mockPrisma, {
      emitNotification: async () => {},
    });

    assert.deepEqual(await service.getUnreadCount('user_1'), {
      unreadCount: 4,
    });

    await assert.rejects(
      () => service.markAsRead('n_1', 'other_user'),
      (err: unknown) => err instanceof NotFoundException,
    );

    const marked = await service.markAsRead('n_1', 'user_1');
    assert.ok(marked.readAt instanceof Date);

    assert.deepEqual(await service.markAllAsRead('user_1'), {
      updatedCount: 4,
    });
  });
});
