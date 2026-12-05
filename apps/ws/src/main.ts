import { createServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { Server } from 'socket.io';
import { HttpApiClient } from './api-client';
import { loadConfig } from './config';
import { registerNamespaces } from './gateway';
import { PresenceService } from './presence.service';
import { SlidingWindowRateLimiter } from './rate-limit';

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  const httpServer = createServer();
  const io = new Server(httpServer, {
    cors: {
      origin: config.corsOrigins,
      credentials: true,
    },
  });

  const pubClient = new Redis(config.redisUrl);
  const subClient = pubClient.duplicate();
  const stateClient = pubClient.duplicate();

  io.adapter(createAdapter(pubClient, subClient));

  const apiClient = new HttpApiClient(config.apiUrl);
  const presenceService = new PresenceService(
    stateClient,
    config.presenceTtlSeconds,
    config.typingTtlSeconds,
  );

  registerNamespaces(io, {
    jwtSecret: config.jwtSecret,
    apiClient,
    presenceService,
    chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
    typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
    presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    await new Promise<void>((resolve) => {
      io.close(() => resolve());
    });
    await Promise.allSettled([
      pubClient.quit(),
      subClient.quit(),
      stateClient.quit(),
    ]);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, () => resolve());
  });
}

void bootstrap();
