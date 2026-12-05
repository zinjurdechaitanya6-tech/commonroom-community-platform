import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { FilesService } from './files.service';
import type { ObjectStorageAdapter } from './s3.service';

describe('Step 10 FilesService', () => {
  it('generates server-side storageKey, validates private-room access, and verifies S3 object before READY', async () => {
    let createdData: Record<string, unknown> | undefined;
    let updatedStatus: string | undefined;

    const makeService = (options: {
      roomType?: 'PUBLIC_CHANNEL' | 'PRIVATE_CHANNEL' | 'DM';
      isParticipant?: boolean;
      headLength?: number;
      uploaderId?: string;
      postDeletedAt?: Date | null;
      messageDeletedAt?: Date | null;
    }) => {
      const mockPrisma = {
        workspaceMembership: {
          findUnique: async () => ({
            id: 'm1',
            workspaceId: 'ws_1',
            userId: 'user_1',
            role: 'MEMBER',
          }),
        },
        room: {
          findFirst: async () =>
            options.roomType
              ? { id: 'room_1', type: options.roomType }
              : null,
        },
        roomParticipant: {
          findUnique: async () =>
            options.isParticipant ? { id: 'part_1' } : null,
        },
        fileObject: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            createdData = data;
            return { id: 'file_1', ...data, createdAt: new Date() };
          },
          findFirst: async () => ({
            id: 'file_1',
            uploaderId: options.uploaderId ?? 'user_1',
            filename: 'pic.png',
            mimeType: 'image/png',
            sizeBytes: 2048,
            storageKey: 'workspaces/ws_1/uploads/uuid-pic.png',
            status: updatedStatus ?? 'PENDING',
            post:
              options.postDeletedAt !== undefined
                ? { id: 'post_1', deletedAt: options.postDeletedAt }
                : null,
            message: options.roomType
              ? {
                  id: 'msg_1',
                  deletedAt: options.messageDeletedAt ?? null,
                  room: { id: 'room_1', type: options.roomType },
                }
              : options.messageDeletedAt !== undefined
                ? {
                    id: 'msg_1',
                    deletedAt: options.messageDeletedAt,
                    room: { id: 'room_1', type: 'PUBLIC_CHANNEL' },
                  }
                : null,
          }),
          update: async ({ data }: { data: { status: string } }) => {
            updatedStatus = data.status;
            return { id: 'file_1', status: data.status };
          },
        },
      } as unknown as PrismaService;

      const mockS3: ObjectStorageAdapter = {
        createPresignedPutUrl: async (key) => `https://s3.local/put/${key}`,
        createPresignedGetUrl: async (key) => `https://s3.local/get/${key}`,
        headObject: async () => ({
          contentLength: options.headLength ?? 2048,
          contentType: 'image/png',
        }),
      };

      return new FilesService(
        mockPrisma,
        new MembershipService(mockPrisma),
        mockS3,
      );
    };

    // Private room denied for non-participant
    await assert.rejects(
      () =>
        makeService({ roomType: 'DM', isParticipant: false }).presignUpload(
          'ws_1',
          'user_1',
          {
            filename: 'secret.png',
            mimeType: 'image/png',
            sizeBytes: 2048,
            roomId: 'room_1',
          },
        ),
      (err: unknown) => err instanceof NotFoundException,
    );

    // Allowed presign creates PENDING record with server-generated storageKey
    const presigned = await makeService({
      roomType: 'PUBLIC_CHANNEL',
    }).presignUpload('ws_1', 'user_1', {
      filename: 'pic.png',
      mimeType: 'image/png',
      sizeBytes: 2048,
      roomId: 'room_1',
    });
    assert.equal(presigned.file.status, 'PENDING');
    assert.match(
      String(createdData?.storageKey),
      /^workspaces\/ws_1\/uploads\/.+-pic\.png$/,
    );

    // Complete fails if wrong uploader or mismatched S3 size
    await assert.rejects(
      () =>
        makeService({ uploaderId: 'other_user' }).completeUpload(
          'ws_1',
          'file_1',
          'user_1',
        ),
      (err: unknown) => err instanceof ForbiddenException,
    );

    await assert.rejects(
      () =>
        makeService({ headLength: 999 }).completeUpload(
          'ws_1',
          'file_1',
          'user_1',
        ),
      (err: unknown) => err instanceof BadRequestException,
    );

    // Complete succeeds when S3 headObject matches
    const completed = await makeService({ headLength: 2048 }).completeUpload(
      'ws_1',
      'file_1',
      'user_1',
    );
    assert.equal(completed.status, 'READY');

    // Download denied for non-participant on DM attachment, allowed for participant
    await assert.rejects(
      () =>
        makeService({ roomType: 'DM', isParticipant: false }).getDownloadUrl(
          'ws_1',
          'file_1',
          'user_1',
        ),
      (err: unknown) => err instanceof NotFoundException,
    );

    const dl = await makeService({
      roomType: 'DM',
      isParticipant: true,
    }).getDownloadUrl('ws_1', 'file_1', 'user_1');
    assert.match(dl.downloadUrl, /^https:\/\/s3\.local\/get\//);

    // Download denied for files attached to soft-deleted posts or messages
    await assert.rejects(
      () =>
        makeService({ postDeletedAt: new Date() }).getDownloadUrl(
          'ws_1',
          'file_1',
          'user_1',
        ),
      (err: unknown) => err instanceof NotFoundException,
    );

    await assert.rejects(
      () =>
        makeService({
          roomType: 'PUBLIC_CHANNEL',
          messageDeletedAt: new Date(),
        }).getDownloadUrl('ws_1', 'file_1', 'user_1'),
      (err: unknown) => err instanceof NotFoundException,
    );
  });
});
