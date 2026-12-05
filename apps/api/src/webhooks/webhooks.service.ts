import https from 'node:https';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, WebhookEventType } from '../generated/prisma/client';
import type { WebhookDeliveryJobData } from '../jobs/job.types';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import type { ApiWebhookEvent, CreateWebhookDto } from './dto/create-webhook.dto';
import { type DnsLookupFn, type ResolvedAddress, validateWebhookUrl } from './ssrf';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  signWebhookPayload,
} from './webhook-crypto';

export interface WebhookHttpSender {
  post(
    url: URL,
    resolvedAddress: ResolvedAddress,
    headers: Record<string, string>,
    rawBody: string,
  ): Promise<{ statusCode: number }>;
}

const defaultHttpSender: WebhookHttpSender = {
  post(url, resolvedAddress, headers, rawBody) {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port ? Number(url.port) : 443,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: {
            ...headers,
            Host: url.host,
            'Content-Length': Buffer.byteLength(rawBody).toString(),
          },
          servername: url.hostname,
          lookup: (_hostname, opts, cb) => {
            if (opts && opts.all) {
              (
                cb as unknown as (
                  err: null,
                  addrs: Array<{ address: string; family: number }>,
                ) => void
              )(null, [
                {
                  address: resolvedAddress.address,
                  family: resolvedAddress.family,
                },
              ]);
            } else {
              cb(null, resolvedAddress.address, resolvedAddress.family);
            }
          },
          timeout: 5000,
        },
        (res) => {
          res.resume();
          const statusCode = res.statusCode ?? 0;
          if (statusCode >= 300 && statusCode < 400) {
            reject(
              new Error(`Webhook redirects are blocked (HTTP ${statusCode})`),
            );
            return;
          }
          resolve({ statusCode });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error('Webhook delivery timed out'));
      });
      req.on('error', reject);
      req.write(rawBody);
      req.end();
    });
  },
};

function toPrismaEvent(event: ApiWebhookEvent): WebhookEventType {
  return event === 'post.created' ? 'POST_CREATED' : 'MESSAGE_CREATED';
}

function toApiEvent(event: WebhookEventType): ApiWebhookEvent {
  return event === 'POST_CREATED' ? 'post.created' : 'message.created';
}

const PLACEHOLDER_ENCRYPTION_KEY =
  'replace-with-a-strong-random-32-byte-secret';

export function validateWebhookEncryptionKey(
  rawKey: string | undefined,
): string {
  if (!rawKey || rawKey.trim().length === 0) {
    throw new Error(
      'WEBHOOK_SECRET_ENCRYPTION_KEY environment variable is required',
    );
  }
  const trimmed = rawKey.trim();
  if (
    trimmed === PLACEHOLDER_ENCRYPTION_KEY ||
    trimmed.startsWith('replace-with-')
  ) {
    throw new Error(
      'WEBHOOK_SECRET_ENCRYPTION_KEY must not use an example placeholder value',
    );
  }
  if (trimmed.length < 32) {
    throw new Error(
      'WEBHOOK_SECRET_ENCRYPTION_KEY must be at least 32 characters long',
    );
  }
  return trimmed;
}

@Injectable()
export class WebhooksService {
  private readonly encryptionKey: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    configService: ConfigService,
  ) {
    this.encryptionKey = validateWebhookEncryptionKey(
      configService.get<string>('WEBHOOK_SECRET_ENCRYPTION_KEY'),
    );
  }

  async createWebhook(
    workspaceId: string,
    userId: string,
    dto: CreateWebhookDto,
    lookupFn?: DnsLookupFn,
  ) {
    await this.requireWorkspaceAdmin(workspaceId, userId);

    try {
      await validateWebhookUrl(dto.url, lookupFn);
    } catch (err: unknown) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Invalid webhook URL',
      );
    }

    const secret = generateWebhookSecret();
    const secretEncrypted = encryptWebhookSecret(secret, this.encryptionKey);
    const events = [...new Set(dto.events)].map(toPrismaEvent);

    const created = await this.prisma.webhookEndpoint.create({
      data: {
        workspaceId,
        createdById: userId,
        url: dto.url,
        description: dto.description ?? null,
        events,
        secretEncrypted,
        isActive: true,
      },
      select: {
        id: true,
        workspaceId: true,
        url: true,
        description: true,
        events: true,
        isActive: true,
        revokedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return {
      ...created,
      events: created.events.map(toApiEvent),
      secret, // Returned once at creation only
    };
  }

  async listWebhooks(workspaceId: string, userId: string) {
    await this.requireWorkspaceAdmin(workspaceId, userId);

    const endpoints = await this.prisma.webhookEndpoint.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        workspaceId: true,
        url: true,
        description: true,
        events: true,
        isActive: true,
        revokedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return endpoints.map((e) => ({
      ...e,
      events: e.events.map(toApiEvent),
    }));
  }

  async revokeWebhook(
    workspaceId: string,
    webhookId: string,
    userId: string,
  ) {
    await this.requireWorkspaceAdmin(workspaceId, userId);

    const existing = await this.prisma.webhookEndpoint.findFirst({
      where: { id: webhookId, workspaceId },
      select: { id: true, revokedAt: true },
    });

    if (!existing) {
      throw new NotFoundException('Webhook endpoint not found');
    }

    const revoked = await this.prisma.webhookEndpoint.update({
      where: { id: existing.id },
      data: {
        isActive: false,
        revokedAt: existing.revokedAt ?? new Date(),
      },
      select: {
        id: true,
        workspaceId: true,
        url: true,
        description: true,
        events: true,
        isActive: true,
        revokedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return {
      ...revoked,
      events: revoked.events.map(toApiEvent),
    };
  }

  async deliverWebhookEvent(
    job: WebhookDeliveryJobData,
    httpSender: WebhookHttpSender = defaultHttpSender,
    lookupFn?: DnsLookupFn,
  ): Promise<void> {
    const endpoints = await this.prisma.webhookEndpoint.findMany({
      where: {
        workspaceId: job.workspaceId,
        isActive: true,
        revokedAt: null,
        events: { has: job.eventType },
      },
      select: {
        id: true,
        url: true,
        secretEncrypted: true,
      },
    });

    for (const endpoint of endpoints) {
      const idempotencyKey = `${endpoint.id}:${job.eventType}:${job.eventId}`;

      let delivery: { id: string; status: string };
      try {
        delivery = await this.prisma.webhookDelivery.create({
          data: {
            endpointId: endpoint.id,
            workspaceId: job.workspaceId,
            eventType: job.eventType,
            eventId: job.eventId,
            idempotencyKey,
            payload: job.payload as Prisma.InputJsonValue,
            status: 'PENDING',
          },
          select: { id: true, status: true },
        });
      } catch (error: unknown) {
        if (this.isUniqueConstraintError(error)) {
          const existing = await this.prisma.webhookDelivery.findUnique({
            where: { idempotencyKey },
            select: { id: true, status: true },
          });
          if (!existing || existing.status === 'DELIVERED') {
            continue;
          }
          delivery = existing;
        } else {
          throw error;
        }
      }

      try {
        const validated = await validateWebhookUrl(endpoint.url, lookupFn);
        const secret = decryptWebhookSecret(
          endpoint.secretEncrypted,
          this.encryptionKey,
        );
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const apiEvent = toApiEvent(job.eventType);
        const rawBody = JSON.stringify({
          id: delivery.id,
          event: apiEvent,
          workspaceId: job.workspaceId,
          createdAt: new Date().toISOString(),
          data: job.payload,
        });
        const signature = signWebhookPayload(
          secret,
          timestamp,
          delivery.id,
          rawBody,
        );

        let responseStatus: number | undefined;
        try {
          const res = await httpSender.post(
            validated.url,
            validated.resolvedAddress,
            {
              'Content-Type': 'application/json',
              'X-Commonroom-Event': apiEvent,
              'X-Commonroom-Delivery': delivery.id,
              'X-Commonroom-Timestamp': timestamp,
              'X-Commonroom-Signature': signature,
            },
            rawBody,
          );
          responseStatus = res.statusCode;

          if (res.statusCode < 200 || res.statusCode >= 300) {
            throw new Error(`Webhook returned HTTP ${res.statusCode}`);
          }

          await this.prisma.webhookDelivery.update({
            where: { id: delivery.id },
            data: {
              status: 'DELIVERED',
              attemptCount: { increment: 1 },
              responseStatus: res.statusCode,
              lastError: null,
              deliveredAt: new Date(),
            },
          });
        } catch (err: unknown) {
          const message =
            err instanceof Error ? err.message : 'Webhook delivery failed';
          await this.prisma.webhookDelivery.update({
            where: { id: delivery.id },
            data: {
              status: 'FAILED',
              attemptCount: { increment: 1 },
              ...(responseStatus !== undefined ? { responseStatus } : {}),
              lastError: message,
            },
          });
          throw err;
        }
      } catch (err: unknown) {
        if (
          !(err instanceof Error) ||
          (!err.message.startsWith('Webhook returned HTTP') &&
            !err.message.startsWith('Webhook redirects') &&
            !err.message.startsWith('Webhook delivery timed out'))
        ) {
          const message =
            err instanceof Error ? err.message : 'Webhook delivery failed';
          await this.prisma.webhookDelivery.update({
            where: { id: delivery.id },
            data: {
              status: 'FAILED',
              attemptCount: { increment: 1 },
              lastError: message,
            },
          });
        }
        throw err;
      }
    }
  }

  private async requireWorkspaceAdmin(
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    const membership = await this.membershipService.requireWorkspaceMember(
      workspaceId,
      userId,
    );
    if (membership.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Workspace ADMIN role required for webhook management',
      );
    }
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
