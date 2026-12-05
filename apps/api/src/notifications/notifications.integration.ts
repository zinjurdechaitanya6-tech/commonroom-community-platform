import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from './notifications.service';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL environment variable is required to run integration tests',
  );
}

describe('NotificationsService PostgreSQL Integration', () => {
  let prisma: PrismaService;

  before(async () => {
    const config = new ConfigService({ DATABASE_URL: databaseUrl });
    prisma = new PrismaService(config);
    await prisma.onModuleInit();
  });

  after(async () => {
    await prisma.onModuleDestroy();
  });

  it('creates exactly one notification row and emits once when three identical jobs run concurrently', async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let workspaceId: string | undefined;
    let user1Id: string | undefined;
    let user2Id: string | undefined;
    let testError: unknown;

    try {
      const user1 = await prisma.user.create({
        data: {
          email: `int_u1_${suffix}@example.com`,
          username: `int_u1_${suffix}`,
          passwordHash: 'hash',
          displayName: 'Integration User 1',
        },
      });
      user1Id = user1.id;

      const user2 = await prisma.user.create({
        data: {
          email: `int_u2_${suffix}@example.com`,
          username: `int_u2_${suffix}`,
          passwordHash: 'hash',
          displayName: 'Integration User 2',
        },
      });
      user2Id = user2.id;

      const workspace = await prisma.workspace.create({
        data: {
          name: `Integration WS ${suffix}`,
          slug: `int-ws-${suffix}`,
        },
      });
      workspaceId = workspace.id;

      await prisma.workspaceMembership.createMany({
        data: [
          { workspaceId: workspace.id, userId: user1.id, role: 'MEMBER' },
          { workspaceId: workspace.id, userId: user2.id, role: 'MEMBER' },
        ],
      });

      const room = await prisma.room.create({
        data: {
          workspaceId: workspace.id,
          type: 'DM',
          dmKey: [user1.id, user2.id].sort().join(':'),
          participants: {
            create: [{ userId: user1.id }, { userId: user2.id }],
          },
        },
      });

      const message = await prisma.message.create({
        data: {
          roomId: room.id,
          authorId: user1.id,
          type: 'TEXT',
          body: 'Concurrent integration idempotency test',
        },
      });

      const emitted: Array<{ recipientId: string; id: string }> = [];
      const service = new NotificationsService(prisma, {
        emitNotification: async (recipientId, notification) => {
          emitted.push({
            recipientId,
            id: (notification as { id: string }).id,
          });
        },
      });

      const job = {
        kind: 'MESSAGE_CREATED' as const,
        messageId: message.id,
        roomId: room.id,
        workspaceId: workspace.id,
        actorId: user1.id,
      };

      await Promise.all([
        service.processNotificationJob(job),
        service.processNotificationJob(job),
        service.processNotificationJob(job),
      ]);

      const rows = await prisma.notification.findMany({
        where: { entityType: 'MESSAGE', entityId: message.id },
        select: {
          id: true,
          recipientId: true,
          type: true,
          idempotencyKey: true,
        },
      });

      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.recipientId, user2.id);
      assert.equal(rows[0]?.type, 'DM_MESSAGE');
      assert.equal(
        rows[0]?.idempotencyKey,
        `DM_MESSAGE:${user2.id}:MESSAGE:${message.id}`,
      );
      assert.equal(emitted.length, 1);
      assert.equal(emitted[0]?.recipientId, user2.id);
    } catch (err: unknown) {
      testError = err;
      throw err;
    } finally {
      const cleanupErrors: Error[] = [];

      if (workspaceId) {
        try {
          await prisma.workspace.delete({ where: { id: workspaceId } });
        } catch (err: unknown) {
          cleanupErrors.push(
            err instanceof Error ? err : new Error(String(err)),
          );
        }
      }
      if (user1Id) {
        try {
          await prisma.user.delete({ where: { id: user1Id } });
        } catch (err: unknown) {
          cleanupErrors.push(
            err instanceof Error ? err : new Error(String(err)),
          );
        }
      }
      if (user2Id) {
        try {
          await prisma.user.delete({ where: { id: user2Id } });
        } catch (err: unknown) {
          cleanupErrors.push(
            err instanceof Error ? err : new Error(String(err)),
          );
        }
      }

      if (cleanupErrors.length > 0) {
        const cleanupError = new AggregateError(
          cleanupErrors,
          'Integration test cleanup failed',
        );
        if (testError) {
          console.error('Integration test cleanup also failed:', cleanupError);
        } else {
          throw cleanupError;
        }
      }
    }
  });
});
