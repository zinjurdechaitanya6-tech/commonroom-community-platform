import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

export const RATE_LIMIT_METADATA_KEY = 'commonroom:rate_limit';

export interface RateLimitOptions {
  keyPrefix: string;
  max: number;
  windowMs: number;
  scope?: 'ip' | 'user';
}

export const RateLimit = (options: RateLimitOptions) =>
  SetMetadata(RATE_LIMIT_METADATA_KEY, options);

/**
 * In-memory sliding-window rate limiter.
 * Note: Limits are enforced per API process; multi-instance deployments
 * should back this with a shared Redis store.
 */
@Injectable()
export class RateLimitService {
  private readonly buckets = new Map<string, number[]>();

  consume(
    key: string,
    max: number,
    windowMs: number,
    now: number = Date.now(),
  ): { allowed: boolean; retryAfterSeconds: number } {
    const cutoff = now - windowMs;
    const timestamps = this.buckets.get(key) ?? [];
    const active = timestamps.filter((ts) => ts > cutoff);

    if (active.length >= max) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000),
      );
      return { allowed: false, retryAfterSeconds };
    }

    active.push(now);
    this.buckets.set(key, active);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rateLimitService: RateLimitService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const options = this.reflector.getAllAndOverride<RateLimitOptions>(
      RATE_LIMIT_METADATA_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!options) {
      return true;
    }

    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: { id?: string } }>();
    const res = http.getResponse<Response>();

    const actorKey =
      options.scope === 'user' && req.user?.id
        ? `user:${req.user.id}`
        : `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;

    const key = `${options.keyPrefix}:${actorKey}`;
    const result = this.rateLimitService.consume(
      key,
      options.max,
      options.windowMs,
    );

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Rate limit exceeded. Please try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
