import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import {
  DIGEST_QUEUE,
  type DigestJobData,
  NOTIFICATIONS_QUEUE,
  type NotificationJobData,
  SEARCH_INDEX_QUEUE,
  type SearchIndexJobData,
  WEBHOOK_DELIVERY_QUEUE,
  type WebhookDeliveryJobData,
} from './jobs/job.types';
import { registerDailyDigestScheduler } from './jobs/jobs.service';
import { DigestService } from './notifications/digest.service';
import { NotificationsService } from './notifications/notifications.service';
import { SearchService } from './search/search.service';
import { WebhooksService } from './webhooks/webhooks.service';
import { WorkerModule } from './worker.module';

async function bootstrapWorker(): Promise<void> {
  const logger = new Logger('BullMQWorker');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const config = app.get(ConfigService);
  const redisUrl = config.getOrThrow<string>('REDIS_URL');
  const digestCron = config.get<string>('DIGEST_CRON', '0 8 * * *');
  const digestTimezone = config.get<string>('DIGEST_TIMEZONE', 'UTC');

  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const searchService = app.get(SearchService);
  const notificationsService = app.get(NotificationsService);
  const digestService = app.get(DigestService);
  const webhooksService = app.get(WebhooksService);

  const digestQueue = new Queue<DigestJobData>(DIGEST_QUEUE, { connection });
  await registerDailyDigestScheduler(digestQueue, digestCron, digestTimezone);

  const searchWorker = new Worker<SearchIndexJobData>(
    SEARCH_INDEX_QUEUE,
    async (job) => {
      await searchService.syncEntityToIndex(job.data.kind, job.data.entityId);
    },
    { connection },
  );

  const notificationsWorker = new Worker<NotificationJobData>(
    NOTIFICATIONS_QUEUE,
    async (job) => {
      await notificationsService.processNotificationJob(job.data);
    },
    { connection },
  );

  const digestWorker = new Worker<DigestJobData>(
    DIGEST_QUEUE,
    async (job) => {
      const refDate = job.data?.referenceDateIso
        ? new Date(job.data.referenceDateIso)
        : new Date();
      await digestService.runDailyDigest(refDate);
    },
    { connection },
  );

  const webhookWorker = new Worker<WebhookDeliveryJobData>(
    WEBHOOK_DELIVERY_QUEUE,
    async (job) => {
      await webhooksService.deliverWebhookEvent(job.data);
    },
    { connection },
  );

  searchWorker.on('failed', (job, err) => {
    logger.error(`search-index job ${job?.id} failed: ${err.message}`);
  });
  notificationsWorker.on('failed', (job, err) => {
    logger.error(`notifications job ${job?.id} failed: ${err.message}`);
  });
  digestWorker.on('failed', (job, err) => {
    logger.error(`digest job ${job?.id} failed: ${err.message}`);
  });
  webhookWorker.on('failed', (job, err) => {
    logger.error(`webhook-delivery job ${job?.id} failed: ${err.message}`);
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;

    await Promise.allSettled([
      searchWorker.close(),
      notificationsWorker.close(),
      digestWorker.close(),
      webhookWorker.close(),
      digestQueue.close(),
    ]);
    await connection.quit();
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  logger.log(
    `BullMQ workers started (digest cron="${digestCron}" tz="${digestTimezone}")`,
  );
}

void bootstrapWorker();
