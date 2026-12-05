import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Emitter } from '@socket.io/redis-emitter';
import Redis from 'ioredis';

export interface NotificationPublisher {
  emitNotification(recipientId: string, notification: unknown): Promise<void>;
}

@Injectable()
export class NotificationEmitterService
  implements NotificationPublisher, OnModuleDestroy
{
  private readonly redis: Redis | null;
  private readonly emitter: Emitter | null;

  constructor(configService: ConfigService) {
    const redisUrl = configService.get<string>('REDIS_URL');
    if (redisUrl) {
      this.redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
      this.emitter = new Emitter(this.redis);
    } else {
      this.redis = null;
      this.emitter = null;
    }
  }

  async emitNotification(
    recipientId: string,
    notification: unknown,
  ): Promise<void> {
    if (!this.emitter) return;
    this.emitter
      .of('/notifications')
      .to(`notify:${recipientId}`)
      .emit('notification:new', notification);
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis?.quit();
  }
}
