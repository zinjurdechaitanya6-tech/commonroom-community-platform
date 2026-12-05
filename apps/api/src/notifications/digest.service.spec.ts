import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type DigestSchedulerQueue,
  registerDailyDigestScheduler,
} from '../jobs/jobs.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DigestService, getPreviousDayWindow } from './digest.service';

describe('DigestService & Repeatable Scheduler', () => {
  it('registers the daily digest scheduler idempotently with a stable scheduler ID and UTC default', async () => {
    const schedulers = new Map<string, { pattern: string; tz: string }>();
    const fakeQueue: DigestSchedulerQueue = {
      upsertJobScheduler: async (id, repeatOpts) => {
        schedulers.set(id, repeatOpts);
        return { id };
      },
    };

    // Simulate two worker processes starting up
    await registerDailyDigestScheduler(fakeQueue);
    await registerDailyDigestScheduler(fakeQueue);

    assert.equal(schedulers.size, 1);
    assert.deepEqual(schedulers.get('daily-digest'), {
      pattern: '0 8 * * *',
      tz: 'UTC',
    });
  });

  it('computes previous day window in non-UTC DIGEST_TIMEZONE consistently', () => {
    // 2026-12-06T03:00:00Z is 2026-12-05T22:00:00-05:00 in America/New_York
    // So "today" in New York is 2026-12-05 and "yesterday" is 2026-12-04
    const refDate = new Date('2026-12-06T03:00:00.000Z');
    const nyWindow = getPreviousDayWindow(refDate, 'America/New_York');
    assert.equal(nyWindow.digestDate, '2026-12-04');
    assert.equal(nyWindow.start.toISOString(), '2026-12-04T05:00:00.000Z');
    assert.equal(nyWindow.end.toISOString(), '2026-12-05T05:00:00.000Z');
  });

  it('computes previous UTC day window, ranks visible posts by votes, and enforces retry idempotency', async () => {
    const refDate = new Date('2026-12-06T08:00:00.000Z');
    const window = getPreviousDayWindow(refDate, 'UTC');
    assert.equal(window.digestDate, '2026-12-05');
    assert.equal(window.start.toISOString(), '2026-12-05T00:00:00.000Z');
    assert.equal(window.end.toISOString(), '2026-12-06T00:00:00.000Z');

    const createdNotifications: Array<Record<string, unknown>> = [];
    const seenKeys = new Set<string>();
    const emitted: string[] = [];

    const mockPrisma = {
      workspace: {
        findMany: async () => [{ id: 'ws_1', name: 'General' }],
      },
      post: {
        findMany: async () => [
          {
            id: 'post_low',
            title: 'Low score',
            createdAt: new Date('2026-12-05T10:00:00.000Z'),
            votes: [{ value: -1 }],
          },
          {
            id: 'post_top',
            title: 'Top voted',
            createdAt: new Date('2026-12-05T09:00:00.000Z'),
            votes: [{ value: 1 }, { value: 1 }, { value: 1 }],
          },
        ],
      },
      workspaceMembership: {
        findMany: async () => [{ userId: 'user_1' }, { userId: 'user_2' }],
      },
      notification: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const key = String(data.idempotencyKey);
          if (seenKeys.has(key)) {
            throw { code: 'P2002' };
          }
          seenKeys.add(key);
          createdNotifications.push(data);
          return { id: `notif_${createdNotifications.length}`, ...data };
        },
      },
    } as unknown as PrismaService;

    const service = new DigestService(mockPrisma, {
      emitNotification: async (recipientId) => {
        emitted.push(recipientId);
      },
    });

    const first = await service.runDailyDigest(refDate);
    assert.deepEqual(first, { digestDate: '2026-12-05', createdCount: 2 });
    assert.equal(createdNotifications[0]?.type, 'SYSTEM');
    assert.equal(
      createdNotifications[0]?.idempotencyKey,
      'DIGEST:user_1:ws_1:2026-12-05',
    );
    const payload = createdNotifications[0]?.payload as {
      topPosts: Array<{ id: string; score: number }>;
    };
    assert.deepEqual(payload.topPosts, [
      { id: 'post_top', title: 'Top voted', score: 3 },
      { id: 'post_low', title: 'Low score', score: -1 },
    ]);

    // Retry same digest run -> idempotent, zero new notifications or emits
    const retry = await service.runDailyDigest(refDate);
    assert.deepEqual(retry, { digestDate: '2026-12-05', createdCount: 0 });
    assert.equal(emitted.length, 2);
  });
});
