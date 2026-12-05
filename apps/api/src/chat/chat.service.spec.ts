import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { ChatService } from './chat.service';

describe('ChatService', () => {
  it('lists workspace rooms scoped to membership and private-room participation', async () => {
    let capturedWhere: Record<string, unknown> | undefined;

    const mockPrisma = {
      workspaceMembership: {
        findUnique: async () => ({
          id: 'mem_1',
          workspaceId: 'ws_1',
          userId: 'user_1',
          role: 'MEMBER',
        }),
      },
      room: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          capturedWhere = args.where;
          return [
            {
              id: 'room_pub',
              workspaceId: 'ws_1',
              type: 'PUBLIC_CHANNEL',
              name: 'general',
              slug: 'general',
              description: null,
              isArchived: false,
              createdAt: new Date(),
            },
          ];
        },
      },
    } as unknown as PrismaService;

    const service = new ChatService(
      mockPrisma,
      new MembershipService(mockPrisma),
    );
    const rooms = await service.listWorkspaceRooms('ws_1', 'user_1');

    assert.equal(rooms.length, 1);
    assert.deepEqual(capturedWhere, {
      workspaceId: 'ws_1',
      isArchived: false,
      OR: [
        { type: 'PUBLIC_CHANNEL' },
        {
          type: { in: ['PRIVATE_CHANNEL', 'DM'] },
          participants: { some: { userId: 'user_1' } },
        },
      ],
    });
  });

  it('allows workspace member into PUBLIC_CHANNEL but requires RoomParticipant for PRIVATE_CHANNEL and DM', async () => {
    const makeService = (
      roomType: 'PUBLIC_CHANNEL' | 'PRIVATE_CHANNEL' | 'DM',
      isParticipant: boolean,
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
            id: 'mem_1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role: 'MEMBER',
          }),
        },
        roomParticipant: {
          findUnique: async () => (isParticipant ? { id: 'part_1' } : null),
        },
      } as unknown as PrismaService;

      return new ChatService(mockPrisma, new MembershipService(mockPrisma));
    };

    const pubAccess = await makeService('PUBLIC_CHANNEL', false).verifyRoomAccess(
      'room_1',
      'user_1',
    );
    assert.equal(pubAccess.allowed, true);

    await assert.rejects(
      () => makeService('PRIVATE_CHANNEL', false).verifyRoomAccess('room_1', 'user_1'),
      (err: unknown) => err instanceof NotFoundException,
    );

    await assert.rejects(
      () => makeService('DM', false).verifyRoomAccess('room_1', 'user_1'),
      (err: unknown) => err instanceof NotFoundException,
    );

    const dmAccess = await makeService('DM', true).verifyRoomAccess(
      'room_1',
      'user_1',
    );
    assert.equal(dmAccess.allowed, true);
  });

  it('rejects empty TEXT messages, archived rooms, and IMAGE/FILE messages without attachmentIds', async () => {
    const makeService = (isArchived: boolean) => {
      const mockPrisma = {
        room: {
          findUnique: async () => ({
            id: 'room_1',
            workspaceId: 'ws_1',
            type: 'PUBLIC_CHANNEL',
            isArchived,
          }),
        },
        workspaceMembership: {
          findUnique: async () => ({
            id: 'mem_1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role: 'MEMBER',
          }),
        },
      } as unknown as PrismaService;

      return new ChatService(mockPrisma, new MembershipService(mockPrisma));
    };

    await assert.rejects(
      () => makeService(true).createMessage('room_1', 'user_1', { type: 'TEXT', body: 'hi' }),
      (err: unknown) => err instanceof ForbiddenException,
    );

    await assert.rejects(
      () => makeService(false).createMessage('room_1', 'user_1', { type: 'TEXT', body: '   ' }),
      (err: unknown) => err instanceof BadRequestException,
    );

    await assert.rejects(
      () => makeService(false).createMessage('room_1', 'user_1', { type: 'IMAGE' }),
      (err: unknown) => err instanceof BadRequestException,
    );

    await assert.rejects(
      () => makeService(false).createMessage('room_1', 'user_1', { type: 'FILE', attachmentIds: [] }),
      (err: unknown) => err instanceof BadRequestException,
    );
  });

  it('validates FileObject readiness, workspace ownership, and unattached state before attaching to a message', async () => {
    let attachedMessageId: string | undefined;

    const makeService = (fileOverrides: Record<string, unknown>) => {
      const mockPrisma = {
        room: {
          findUnique: async () => ({
            id: 'room_1',
            workspaceId: 'ws_1',
            type: 'PUBLIC_CHANNEL',
            isArchived: false,
          }),
        },
        workspaceMembership: {
          findUnique: async () => ({
            id: 'mem_1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role: 'MEMBER',
          }),
        },
        fileObject: {
          findMany: async () => [
            {
              id: 'file_1',
              workspaceId: 'ws_1',
              uploaderId: 'user_1',
              status: 'READY',
              postId: null,
              messageId: null,
              ...fileOverrides,
            },
          ],
        },
        $transaction: async (
          fn: (tx: Record<string, unknown>) => Promise<unknown>,
        ) => {
          const tx = {
            message: {
              create: async () => ({ id: 'msg_1' }),
              findUniqueOrThrow: async () => ({
                id: 'msg_1',
                roomId: 'room_1',
                authorId: 'user_1',
                type: 'IMAGE',
                body: null,
                attachments: [
                  {
                    id: 'file_1',
                    filename: 'photo.png',
                    mimeType: 'image/png',
                    sizeBytes: 1024,
                    storageKey: 'ws_1/photo.png',
                    status: 'READY',
                  },
                ],
              }),
            },
            fileObject: {
              updateMany: async (args: { data: { messageId: string } }) => {
                attachedMessageId = args.data.messageId;
                return { count: 1 };
              },
            },
          };
          return fn(tx);
        },
      } as unknown as PrismaService;

      return new ChatService(mockPrisma, new MembershipService(mockPrisma));
    };

    // Wrong workspace
    await assert.rejects(
      () =>
        makeService({ workspaceId: 'ws_other' }).createMessage(
          'room_1',
          'user_1',
          { type: 'IMAGE', attachmentIds: ['file_1'] },
        ),
      (err: unknown) => err instanceof BadRequestException,
    );

    // Not READY
    await assert.rejects(
      () =>
        makeService({ status: 'PENDING' }).createMessage('room_1', 'user_1', {
          type: 'FILE',
          attachmentIds: ['file_1'],
        }),
      (err: unknown) => err instanceof BadRequestException,
    );

    // Already linked
    await assert.rejects(
      () =>
        makeService({ postId: 'post_99' }).createMessage('room_1', 'user_1', {
          type: 'IMAGE',
          attachmentIds: ['file_1'],
        }),
      (err: unknown) => err instanceof BadRequestException,
    );

    // Different uploader
    await assert.rejects(
      () =>
        makeService({ uploaderId: 'other_user' }).createMessage(
          'room_1',
          'user_1',
          { type: 'IMAGE', attachmentIds: ['file_1'] },
        ),
      (err: unknown) => err instanceof ForbiddenException,
    );

    // Valid READY attachment
    const created = (await makeService({}).createMessage('room_1', 'user_1', {
      type: 'IMAGE',
      attachmentIds: ['file_1'],
    })) as { id: string; attachments: Array<{ id: string }> };

    assert.equal(created.id, 'msg_1');
    assert.equal(attachedMessageId, 'msg_1');
    assert.equal(created.attachments[0]?.id, 'file_1');
  });
});
