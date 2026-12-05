import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import {
  DIGEST_SCHEDULER_ID,
  NOTIFICATIONS_QUEUE,
  type NotificationJobData,
  SEARCH_INDEX_QUEUE,
  type SearchIndexJobData,
  WEBHOOK_DELIVERY_QUEUE,
  type WebhookDeliveryJobData,
} from './job.types';

export interface DigestSchedulerQueue {
  upsertJobScheduler(
    schedulerId: string,
    repeatOpts: { pattern: string; tz: string },
    jobTemplate: { name: string; data: Record<string, never> },
  ): Promise<unknown>;
}

/**
 * Registers the repeatable daily digest job using a stable scheduler ID so
 * starting multiple worker processes does not create duplicate schedules.
 */
export async function registerDailyDigestScheduler(
  queue: DigestSchedulerQueue,
  cronPattern: string = '0 8 * * *',
  timezone: string = 'UTC',
): Promise<void> {
  await queue.upsertJobScheduler(
    DIGEST_SCHEDULER_ID,
    { pattern: cronPattern, tz: timezone },
    { name: DIGEST_SCHEDULER_ID, data: {} },
  );
}

@Injectable()
export class JobsService implements OnModuleDestroy {
  private readonly redis: Redis | null;
  private readonly searchQueue: Queue<SearchIndexJobData> | null;
  private readonly notificationsQueue: Queue<NotificationJobData> | null;
  private readonly webhookQueue: Queue<WebhookDeliveryJobData> | null;

  constructor(configService: ConfigService) {
    const redisUrl = configService.get<string>('REDIS_URL');
    if (redisUrl) {
      this.redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
      this.searchQueue = new Queue<SearchIndexJobData>(SEARCH_INDEX_QUEUE, {
        connection: this.redis,
        defaultJobOptions: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: true,
        },
      });
      this.notificationsQueue = new Queue<NotificationJobData>(
        NOTIFICATIONS_QUEUE,
        {
          connection: this.redis,
          defaultJobOptions: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 1000 },
            removeOnComplete: true,
          },
        },
      );
      this.webhookQueue = new Queue<WebhookDeliveryJobData>(
        WEBHOOK_DELIVERY_QUEUE,
        {
          connection: this.redis,
          defaultJobOptions: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 2000 },
            removeOnComplete: true,
          },
        },
      );
    } else {
      this.redis = null;
      this.searchQueue = null;
      this.notificationsQueue = null;
      this.webhookQueue = null;
    }
  }

  async enqueueSearchIndex(data: SearchIndexJobData): Promise<void> {
    if (!this.searchQueue) return;
    await this.searchQueue.add(
      `${data.kind.toLowerCase()}:${data.entityId}`,
      data,
      {
        jobId: `${data.kind}-${data.entityId}`,
      },
    );
  }

  async enqueueNotification(data: NotificationJobData): Promise<void> {
    if (!this.notificationsQueue) return;
    const entityId =
      data.kind === 'POST_CREATED'
        ? data.postId
        : data.kind === 'COMMENT_CREATED'
          ? data.commentId
          : data.messageId;
    await this.notificationsQueue.add(data.kind, data, {
      jobId: `${data.kind}-${entityId}`,
    });
  }

  async enqueueWebhookDelivery(data: WebhookDeliveryJobData): Promise<void> {
    if (!this.webhookQueue) return;
    await this.webhookQueue.add(data.eventType, data, {
      jobId: `${data.workspaceId}-${data.eventType}-${data.eventId}`,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([
      this.searchQueue?.close(),
      this.notificationsQueue?.close(),
      this.webhookQueue?.close(),
      this.redis?.quit(),
    ]);
  }
}
