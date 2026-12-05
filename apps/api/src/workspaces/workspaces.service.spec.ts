import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { PrismaService } from '../prisma/prisma.service';
import { CreateWorkspaceDto } from './dto/create-workspace.dto';
import { WorkspacesService } from './workspaces.service';

describe('WorkspacesService & CreateWorkspaceDto', () => {
  it('creates a workspace, ADMIN membership, default category, and public channel in one transaction', async () => {
    let createdWorkspace: Record<string, unknown> | undefined;
    let createdMembership: Record<string, unknown> | undefined;
    let createdCategory: Record<string, unknown> | undefined;
    let createdRoom: Record<string, unknown> | undefined;

    const mockPrisma = {
      $transaction: async (
        fn: (tx: Record<string, unknown>) => Promise<unknown>,
      ) => {
        const tx = {
          workspace: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              createdWorkspace = data;
              return {
                id: 'ws_new',
                name: data.name,
                slug: data.slug,
                description: data.description,
                createdAt: new Date('2026-01-01T00:00:00Z'),
              };
            },
          },
          workspaceMembership: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              createdMembership = data;
              return { id: 'mem_1', ...data };
            },
          },
          category: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              createdCategory = data;
              return { id: 'cat_1', ...data };
            },
          },
          room: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              createdRoom = data;
              return { id: 'room_1', ...data };
            },
          },
        };
        return fn(tx);
      },
    } as unknown as PrismaService;

    const service = new WorkspacesService(mockPrisma);
    const result = await service.createWorkspace('user_spider', {
      name: 'Spider HQ',
      description: 'Community space',
    });

    assert.equal(result.id, 'ws_new');
    assert.equal(result.slug, 'spider-hq');
    assert.equal(result.role, 'ADMIN');
    assert.deepEqual(createdWorkspace, {
      name: 'Spider HQ',
      slug: 'spider-hq',
      description: 'Community space',
    });
    assert.deepEqual(createdMembership, {
      workspaceId: 'ws_new',
      userId: 'user_spider',
      role: 'ADMIN',
    });
    assert.equal(createdCategory?.slug, 'general');
    assert.equal(createdRoom?.type, 'PUBLIC_CHANNEL');
    assert.equal(createdRoom?.slug, 'general');
  });

  it('rejects duplicate workspace slugs with ConflictException (P2002)', async () => {
    const mockPrisma = {
      $transaction: async () => {
        const err = new Error('Unique constraint failed') as Error & {
          code?: string;
        };
        err.code = 'P2002';
        throw err;
      },
    } as unknown as PrismaService;

    const service = new WorkspacesService(mockPrisma);

    await assert.rejects(
      () =>
        service.createWorkspace('user_1', {
          name: 'Acme',
          slug: 'acme',
        }),
      (err: unknown) => err instanceof ConflictException,
    );
  });

  it('validates DTO and rejects invalid names/slugs', async () => {
    const badDto = plainToInstance(CreateWorkspaceDto, {
      name: 'A',
      slug: 'INVALID SLUG!',
    });
    const errors = await validate(badDto);
    assert.ok(errors.length >= 2);

    const mockPrisma = {} as unknown as PrismaService;
    const service = new WorkspacesService(mockPrisma);

    await assert.rejects(
      () => service.createWorkspace('user_1', { name: '!' }),
      (err: unknown) => err instanceof BadRequestException,
    );
  });

  it('lists workspaces scoped to user membership and preserves role', async () => {
    let capturedWhere: Record<string, unknown> | undefined;
    const mockPrisma = {
      workspaceMembership: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          capturedWhere = args.where;
          return [
            {
              role: 'ADMIN',
              workspace: {
                id: 'ws_1',
                name: 'Spider HQ',
                slug: 'spider-hq',
                description: null,
                createdAt: new Date('2026-01-01T00:00:00Z'),
              },
            },
          ];
        },
      },
    } as unknown as PrismaService;

    const service = new WorkspacesService(mockPrisma);
    const list = await service.listUserWorkspaces('user_spider');

    assert.deepEqual(capturedWhere, { userId: 'user_spider' });
    assert.equal(list.length, 1);
    assert.equal(list[0]?.role, 'ADMIN');
    assert.equal(list[0]?.slug, 'spider-hq');
  });
});
