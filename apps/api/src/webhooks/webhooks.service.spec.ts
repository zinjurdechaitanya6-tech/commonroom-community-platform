import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatService } from '../chat/chat.service';
import type { JobsService } from '../jobs/jobs.service';
import type { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { validateWebhookUrl } from './ssrf';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from './webhook-crypto';
import { WebhooksService } from './webhooks.service';

const ENCRYPTION_KEY = 'test-webhook-encryption-key-32-bytes!';

describe('Step 9 Webhooks & SSRF Protection', () => {
  it('fails startup when WEBHOOK_SECRET_ENCRYPTION_KEY is missing, placeholder, or too short', () => {
    const mockPrisma = {} as unknown as PrismaService;
    const membershipService = new MembershipService(mockPrisma);

    assert.throws(
      () => new WebhooksService(mockPrisma, membershipService, new ConfigService({})),
      /required/,
    );
    assert.throws(
      () =>
        new WebhooksService(
          mockPrisma,
          membershipService,
          new ConfigService({
            WEBHOOK_SECRET_ENCRYPTION_KEY:
              'replace-with-a-strong-random-32-byte-secret',
          }),
        ),
      /placeholder/,
    );
    assert.throws(
      () =>
        new WebhooksService(
          mockPrisma,
          membershipService,
          new ConfigService({
            WEBHOOK_SECRET_ENCRYPTION_KEY: 'too-short-key',
          }),
        ),
      /at least 32/,
    );
  });

  it('restricts webhook management to workspace ADMINs and encrypts secrets at rest', async () => {
    const makeService = (role: 'ADMIN' | 'MOD' | 'MEMBER') => {
      let storedEncrypted = '';
      const mockPrisma = {
        workspaceMembership: {
          findUnique: async () => ({
            id: 'm1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role,
          }),
        },
        webhookEndpoint: {
          create: async ({ data }: { data: { secretEncrypted: string } }) => {
            storedEncrypted = data.secretEncrypted;
            return {
              id: 'wh_1',
              workspaceId: 'ws_1',
              url: 'https://hooks.example.com/events',
              description: null,
              events: ['POST_CREATED'],
              isActive: true,
              revokedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
          findMany: async () => [
            {
              id: 'wh_1',
              workspaceId: 'ws_1',
              url: 'https://hooks.example.com/events',
              description: null,
              events: ['POST_CREATED'],
              isActive: true,
              revokedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
        },
      } as unknown as PrismaService;

      const config = new ConfigService({
        WEBHOOK_SECRET_ENCRYPTION_KEY: ENCRYPTION_KEY,
      });

      return {
        service: new WebhooksService(
          mockPrisma,
          new MembershipService(mockPrisma),
          config,
        ),
        getStoredEncrypted: () => storedEncrypted,
      };
    };

    // MOD and MEMBER rejected
    await assert.rejects(
      () =>
        makeService('MOD').service.createWebhook(
          'ws_1',
          'user_1',
          { url: 'https://hooks.example.com/events', events: ['post.created'] },
          async () => [{ address: '93.184.216.34', family: 4 }],
        ),
      (err: unknown) => err instanceof ForbiddenException,
    );

    await assert.rejects(
      () => makeService('MEMBER').service.listWebhooks('ws_1', 'user_1'),
      (err: unknown) => err instanceof ForbiddenException,
    );

    // ADMIN succeeds, secret returned once and encrypted at rest
    const admin = makeService('ADMIN');
    const created = await admin.service.createWebhook(
      'ws_1',
      'user_1',
      { url: 'https://hooks.example.com/events', events: ['post.created'] },
      async () => [{ address: '93.184.216.34', family: 4 }],
    );
    assert.ok(created.secret.length === 64);
    assert.notEqual(admin.getStoredEncrypted(), created.secret);
    assert.equal(
      decryptWebhookSecret(admin.getStoredEncrypted(), ENCRYPTION_KEY),
      created.secret,
    );

    const listed = await admin.service.listWebhooks('ws_1', 'user_1');
    assert.equal('secret' in listed[0], false);
    assert.equal('secretEncrypted' in listed[0], false);
  });

  it('blocks non-HTTPS, local, private, link-local, and DNS-resolved private SSRF URLs', async () => {
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

    await assert.rejects(
      () => validateWebhookUrl('http://hooks.example.com/hook', publicDns),
      /HTTPS/,
    );
    await assert.rejects(
      () => validateWebhookUrl('https://localhost/hook', publicDns),
      /not allowed/,
    );
    await assert.rejects(
      () => validateWebhookUrl('https://127.0.0.1/hook', publicDns),
      /public IP/,
    );
    await assert.rejects(
      () => validateWebhookUrl('https://169.254.169.254/latest/meta-data', publicDns),
      /public IP/,
    );
    await assert.rejects(
      () => validateWebhookUrl('https://10.0.0.5/hook', publicDns),
      /public IP/,
    );
    await assert.rejects(
      () =>
        validateWebhookUrl('https://rebind.example.com/hook', async () => [
          { address: '192.168.1.10', family: 4 },
        ]),
      /public IP/,
    );

    const valid = await validateWebhookUrl(
      'https://hooks.example.com/hook',
      publicDns,
    );
    assert.equal(valid.resolvedAddress.address, '93.184.216.34');
  });

  it('signs webhook deliveries with HMAC-SHA256, retries failures, and deduplicates delivered records', async () => {
    const secret = '0123456789abcdef0123456789abcdef';
    const encrypted = encryptWebhookSecret(secret, ENCRYPTION_KEY);

    const deliveries = new Map<
      string,
      { id: string; status: string; attemptCount: number }
    >();
    const sentRequests: Array<{
      headers: Record<string, string>;
      rawBody: string;
    }> = [];

    const mockPrisma = {
      workspaceMembership: { findUnique: async () => null },
      webhookEndpoint: {
        findMany: async () => [
          { id: 'wh_1', url: 'https://hooks.example.com/hook', secretEncrypted: encrypted },
        ],
      },
      webhookDelivery: {
        create: async ({
          data,
        }: {
          data: { idempotencyKey: string };
        }) => {
          if (deliveries.has(data.idempotencyKey)) {
            throw { code: 'P2002' };
          }
          const rec = { id: 'del_1', status: 'PENDING', attemptCount: 0 };
          deliveries.set(data.idempotencyKey, rec);
          return rec;
        },
        findUnique: async ({
          where,
        }: {
          where: { idempotencyKey: string };
        }) => deliveries.get(where.idempotencyKey) ?? null,
        update: async ({
          data,
        }: {
          data: { status: string };
        }) => {
          const rec = deliveries.get('wh_1:POST_CREATED:post_1')!;
          rec.status = data.status;
          rec.attemptCount += 1;
          return rec;
        },
      },
    } as unknown as PrismaService;

    const service = new WebhooksService(
      mockPrisma,
      new MembershipService(mockPrisma),
      new ConfigService({ WEBHOOK_SECRET_ENCRYPTION_KEY: ENCRYPTION_KEY }),
    );

    const job = {
      workspaceId: 'ws_1',
      eventType: 'POST_CREATED' as const,
      eventId: 'post_1',
      payload: { postId: 'post_1', title: 'Hello' },
    };

    // 1. First attempt fails (HTTP 500) -> status FAILED, attemptCount 1
    await assert.rejects(() =>
      service.deliverWebhookEvent(
        job,
        {
          post: async () => ({ statusCode: 500 }),
        },
        async () => [{ address: '93.184.216.34', family: 4 }],
      ),
    );
    assert.equal(deliveries.get('wh_1:POST_CREATED:post_1')?.status, 'FAILED');
    assert.equal(deliveries.get('wh_1:POST_CREATED:post_1')?.attemptCount, 1);

    // 2. Retry succeeds (HTTP 200) -> status DELIVERED, valid HMAC signature
    await service.deliverWebhookEvent(
      job,
      {
        post: async (_url, _addr, headers, rawBody) => {
          sentRequests.push({ headers, rawBody });
          return { statusCode: 200 };
        },
      },
      async () => [{ address: '93.184.216.34', family: 4 }],
    );
    assert.equal(deliveries.get('wh_1:POST_CREATED:post_1')?.status, 'DELIVERED');
    assert.equal(sentRequests.length, 1);

    const { headers, rawBody } = sentRequests[0];
    assert.equal(
      verifyWebhookSignature(
        secret,
        headers['X-Commonroom-Timestamp'],
        headers['X-Commonroom-Delivery'],
        rawBody,
        headers['X-Commonroom-Signature'],
      ),
      true,
    );
    assert.equal(
      signWebhookPayload(
        secret,
        headers['X-Commonroom-Timestamp'],
        headers['X-Commonroom-Delivery'],
        rawBody,
      ),
      headers['X-Commonroom-Signature'],
    );

    // 3. Duplicate retry after DELIVERED -> skipped (no extra HTTP call)
    await service.deliverWebhookEvent(
      job,
      {
        post: async () => {
          throw new Error('Should not resend after DELIVERED');
        },
      },
      async () => [{ address: '93.184.216.34', family: 4 }],
    );
  });

  it('enqueues message.created webhooks only for PUBLIC_CHANNEL and never for PRIVATE_CHANNEL or DM', async () => {
    const enqueuedWebhooks: Array<{ eventType: string; eventId: string }> = [];

    const makeChatService = (
      roomType: 'PUBLIC_CHANNEL' | 'PRIVATE_CHANNEL' | 'DM',
    ) => {
      const mockPrisma = {
        room: {
          findUnique: async () => ({
            id: 'room_1',
            workspaceId: 'ws_1',
            type: roomType,
            isArchived: false,
          }),
        },
        workspaceMembership: {
          findUnique: async () => ({
            id: 'm1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role: 'MEMBER',
          }),
        },
        roomParticipant: {
          findUnique: async () => ({ id: 'part_1' }),
        },
        $transaction: async (
          fn: (tx: Record<string, unknown>) => Promise<unknown>,
        ) => {
          const tx = {
            message: {
              create: async () => ({ id: `msg_${roomType}` }),
              findUniqueOrThrow: async () => ({
                id: `msg_${roomType}`,
                roomId: 'room_1',
                authorId: 'user_1',
                type: 'TEXT',
                body: 'Hello',
                createdAt: new Date(),
                updatedAt: new Date(),
                author: {
                  id: 'user_1',
                  username: 'alice',
                  displayName: 'Alice',
                  avatarKey: null,
                },
                attachments: [],
              }),
            },
          };
          return fn(tx);
        },
      } as unknown as PrismaService;

      const mockJobs = {
        enqueueNotification: async () => {},
        enqueueWebhookDelivery: async (data: {
          eventType: string;
          eventId: string;
        }) => {
          enqueuedWebhooks.push(data);
        },
      } as unknown as JobsService;

      return new ChatService(
        mockPrisma,
        new MembershipService(mockPrisma),
        mockJobs,
      );
    };

    await makeChatService('PRIVATE_CHANNEL').createMessage('room_1', 'user_1', {
      type: 'TEXT',
      body: 'Secret',
    });
    await makeChatService('DM').createMessage('room_1', 'user_1', {
      type: 'TEXT',
      body: 'Private DM',
    });
    assert.equal(enqueuedWebhooks.length, 0);

    await makeChatService('PUBLIC_CHANNEL').createMessage('room_1', 'user_1', {
      type: 'TEXT',
      body: 'Public hello',
    });
    assert.equal(enqueuedWebhooks.length, 1);
    assert.equal(enqueuedWebhooks[0]?.eventId, 'msg_PUBLIC_CHANNEL');
  });
});
