import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BadRequestException,
  ConflictException,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  RateLimitGuard,
  RateLimitService,
} from '../common/rate-limit/rate-limit.guard';
import type { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { ModerationService } from './moderation.service';
import { evaluateToxicityHeuristic } from './toxicity-heuristic';

describe('Step 8 Moderation & Rate Limiting', () => {
  it('enforces workspace isolation and rejects cross-workspace or invalid report targets', async () => {
    const makeService = (isMember: boolean, targetFound: boolean) => {
      const mockPrisma = {
        workspaceMembership: {
          findUnique: async () =>
            isMember
              ? { id: 'm1', workspaceId: 'ws_1', userId: 'user_1', role: 'MEMBER' }
              : null,
        },
        post: {
          findFirst: async () => (targetFound ? { id: 'post_1' } : null),
        },
      } as unknown as PrismaService;

      return new ModerationService(
        mockPrisma,
        new MembershipService(mockPrisma),
      );
    };

    await assert.rejects(
      () =>
        makeService(false, true).createReport('ws_1', 'outsider', {
          targetType: 'POST',
          targetId: 'post_1',
          reason: 'Spam',
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    await assert.rejects(
      () =>
        makeService(true, false).createReport('ws_1', 'user_1', {
          targetType: 'POST',
          targetId: 'post_in_other_ws',
          reason: 'Spam',
        }),
      (err: unknown) => err instanceof NotFoundException,
    );
  });

  it('allows workspace members to report targets and blocks duplicate open reports', async () => {
    let hasExistingOpen = false;
    let createdData: Record<string, unknown> | undefined;

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'm1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      comment: {
        findFirst: async () => ({ id: 'comment_1' }),
      },
      report: {
        findFirst: async () => (hasExistingOpen ? { id: 'rep_existing' } : null),
        create: async (args: { data: Record<string, unknown> }) => {
          createdData = args.data;
          return { id: 'rep_1', ...args.data };
        },
      },
    } as unknown as PrismaService;

    const service = new ModerationService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );

    const created = await service.createReport('ws_1', 'user_1', {
      targetType: 'COMMENT',
      targetId: 'comment_1',
      reason: 'Harassment',
    });
    assert.equal(created.id, 'rep_1');
    assert.equal(createdData?.commentId, 'comment_1');
    assert.equal(createdData?.status, 'OPEN');

    hasExistingOpen = true;
    await assert.rejects(
      () =>
        service.createReport('ws_1', 'user_1', {
          targetType: 'COMMENT',
          targetId: 'comment_1',
          reason: 'Harassment again',
        }),
      (err: unknown) => err instanceof ConflictException,
    );
  });

  it('restricts moderation queue and resolution to ADMIN/MOD members', async () => {
    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'm1',
          workspaceId: 'ws_1',
          userId: 'member_1',
          role: 'MEMBER',
        }),
      },
    } as unknown as PrismaService;

    const service = new ModerationService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );

    await assert.rejects(
      () =>
        service.listModerationQueue('ws_1', 'member_1', {
          page: 1,
          limit: 20,
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    await assert.rejects(
      () =>
        service.resolveReport('ws_1', 'rep_1', 'member_1', {
          resolution: 'DISMISSED',
          actionType: 'DISMISS_REPORT',
        }),
      (err: unknown) => err instanceof ForbiddenException,
    );
  });

  it('resolves open reports, applies supported actions, and records ModerationAction', async () => {
    let postDeletedAt: Date | undefined;
    let actionCreated: Record<string, unknown> | undefined;
    let reportUpdatedStatus: string | undefined;

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'm1',
          workspaceId: 'ws_1',
          userId: 'mod_1',
          role: 'MOD',
        }),
      },
      report: {
        findFirst: async () => ({
          id: 'rep_1',
          workspaceId: 'ws_1',
          status: 'OPEN',
          postId: 'post_1',
          commentId: null,
          messageId: null,
          targetUserId: null,
        }),
      },
      $transaction: async (
        fn: (tx: Record<string, unknown>) => Promise<unknown>,
      ) => {
        const tx = {
          post: {
            update: async (args: { data: { deletedAt?: Date } }) => {
              postDeletedAt = args.data.deletedAt;
              return { id: 'post_1' };
            },
          },
          report: {
            update: async (args: { data: { status: string } }) => {
              reportUpdatedStatus = args.data.status;
              return { id: 'rep_1', status: args.data.status };
            },
          },
          moderationAction: {
            create: async (args: { data: Record<string, unknown> }) => {
              actionCreated = args.data;
              return { id: 'act_1', ...args.data };
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const service = new ModerationService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );

    // Reject incompatible action for POST target
    await assert.rejects(
      () =>
        service.resolveReport('ws_1', 'rep_1', 'mod_1', {
          resolution: 'RESOLVED',
          actionType: 'BAN',
        }),
      (err: unknown) => err instanceof BadRequestException,
    );

    // Valid HIDE action on POST
    const res = await service.resolveReport('ws_1', 'rep_1', 'mod_1', {
      resolution: 'RESOLVED',
      actionType: 'HIDE',
      reason: 'Removed spam post',
    });

    assert.ok(postDeletedAt instanceof Date);
    assert.equal(reportUpdatedStatus, 'RESOLVED');
    assert.equal(actionCreated?.actionType, 'HIDE');
    assert.equal(actionCreated?.targetType, 'POST');
    assert.equal(actionCreated?.targetId, 'post_1');
    assert.equal(res.moderationAction.id, 'act_1');
  });

  it('rejects unsupported user actions (WARN, MUTE, BAN, UNBAN) without closing the report or writing ModerationAction', async () => {
    let transactionCalled = false;

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'm1',
          workspaceId: 'ws_1',
          userId: 'mod_1',
          role: 'ADMIN',
        }),
      },
      report: {
        findFirst: async () => ({
          id: 'rep_user',
          workspaceId: 'ws_1',
          status: 'OPEN',
          postId: null,
          commentId: null,
          messageId: null,
          targetUserId: 'user_target',
        }),
      },
      $transaction: async () => {
        transactionCalled = true;
        throw new Error('Transaction should not run for unsupported actions');
      },
    } as unknown as PrismaService;

    const service = new ModerationService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );

    for (const actionType of ['WARN', 'MUTE', 'BAN', 'UNBAN'] as const) {
      await assert.rejects(
        () =>
          service.resolveReport('ws_1', 'rep_user', 'mod_1', {
            resolution: 'RESOLVED',
            actionType,
          }),
        (err: unknown) => err instanceof BadRequestException,
      );
    }

    assert.equal(transactionCalled, false);
  });

  it('enforces room visibility when reporting messages (allows public channels, requires RoomParticipant for private/DM)', async () => {
    const makeService = (
      roomType: 'PUBLIC_CHANNEL' | 'PRIVATE_CHANNEL' | 'DM',
      isParticipant: boolean,
    ) => {
      const mockPrisma = {
        workspaceMembership: {
          findUnique: async () => ({
            id: 'm1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role: 'MEMBER',
          }),
        },
        message: {
          findFirst: async () => ({
            id: 'msg_1',
            room: { id: 'room_1', type: roomType },
          }),
        },
        roomParticipant: {
          findUnique: async () => (isParticipant ? { id: 'part_1' } : null),
        },
        report: {
          findFirst: async () => null,
          create: async (args: { data: Record<string, unknown> }) => ({
            id: 'rep_msg',
            ...args.data,
          }),
        },
      } as unknown as PrismaService;

      return new ModerationService(
        mockPrisma,
        new MembershipService(mockPrisma),
      );
    };

    // Public channel allowed for any workspace member
    const pubReport = await makeService('PUBLIC_CHANNEL', false).createReport(
      'ws_1',
      'user_1',
      { targetType: 'MESSAGE', targetId: 'msg_1', reason: 'Spam' },
    );
    assert.equal(pubReport.id, 'rep_msg');

    // Private channel & DM denied with NotFoundException when not a RoomParticipant
    await assert.rejects(
      () =>
        makeService('PRIVATE_CHANNEL', false).createReport('ws_1', 'user_1', {
          targetType: 'MESSAGE',
          targetId: 'msg_1',
          reason: 'Spam',
        }),
      (err: unknown) =>
        err instanceof NotFoundException &&
        err.message === 'Target message not found in this workspace',
    );

    await assert.rejects(
      () =>
        makeService('DM', false).createReport('ws_1', 'user_1', {
          targetType: 'MESSAGE',
          targetId: 'msg_1',
          reason: 'Spam',
        }),
      (err: unknown) =>
        err instanceof NotFoundException &&
        err.message === 'Target message not found in this workspace',
    );

    // DM allowed when reporter is a RoomParticipant
    const dmReport = await makeService('DM', true).createReport(
      'ws_1',
      'user_1',
      { targetType: 'MESSAGE', targetId: 'msg_1', reason: 'Spam' },
    );
    assert.equal(dmReport.id, 'rep_msg');
  });

  it('enforces API rate limits and returns 429 Too Many Requests with Retry-After', () => {
    const rateLimitService = new RateLimitService();
    const reflector = {
      getAllAndOverride: () => ({
        keyPrefix: 'auth:login',
        max: 2,
        windowMs: 60_000,
        scope: 'ip',
      }),
    } as unknown as Reflector;

    const guard = new RateLimitGuard(reflector, rateLimitService);
    const headers: Record<string, string> = {};
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ ip: '127.0.0.1' }),
        getResponse: () => ({
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
        }),
      }),
    } as unknown as ExecutionContext;

    assert.equal(guard.canActivate(ctx), true);
    assert.equal(guard.canActivate(ctx), true);

    assert.throws(
      () => guard.canActivate(ctx),
      (err: unknown) =>
        err instanceof HttpException &&
        err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
    );
    assert.ok(Number(headers['Retry-After']) >= 1);
  });

  it('flags obvious heuristic keywords in the lightweight toxicity stub', () => {
    const clean = evaluateToxicityHeuristic('Great architecture discussion!');
    assert.equal(clean.flagged, false);
    assert.equal(clean.isHeuristicStub, true);

    const flagged = evaluateToxicityHeuristic('Free crypto phishing scam link');
    assert.equal(flagged.flagged, true);
    assert.deepEqual(flagged.matchedTerms, ['scam', 'phishing']);
  });
});
