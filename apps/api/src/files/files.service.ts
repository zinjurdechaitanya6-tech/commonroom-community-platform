import crypto from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { MAX_UPLOAD_BYTES, PresignUploadDto } from './dto/presign-upload.dto';
import { type ObjectStorageAdapter, S3Service } from './s3.service';

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file';
}

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    @Inject(S3Service)
    private readonly s3: ObjectStorageAdapter,
  ) {}

  async presignUpload(
    workspaceId: string,
    userId: string,
    dto: PresignUploadDto,
  ) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    if (dto.roomId) {
      const room = await this.prisma.room.findFirst({
        where: { id: dto.roomId, workspaceId, isArchived: false },
        select: { id: true, type: true },
      });
      if (!room) {
        throw new NotFoundException('Room not found in this workspace');
      }
      if (room.type === 'PRIVATE_CHANNEL' || room.type === 'DM') {
        const participant = await this.prisma.roomParticipant.findUnique({
          where: { roomId_userId: { roomId: room.id, userId } },
          select: { id: true },
        });
        if (!participant) {
          throw new NotFoundException('Room not found in this workspace');
        }
      }
    }

    const storageKey = `workspaces/${workspaceId}/uploads/${crypto.randomUUID()}-${sanitizeFilename(dto.filename)}`;

    const file = await this.prisma.fileObject.create({
      data: {
        workspaceId,
        uploaderId: userId,
        filename: dto.filename,
        mimeType: dto.mimeType,
        sizeBytes: dto.sizeBytes,
        storageKey,
        status: 'PENDING',
      },
      select: {
        id: true,
        workspaceId: true,
        filename: true,
        mimeType: true,
        sizeBytes: true,
        storageKey: true,
        status: true,
        createdAt: true,
      },
    });

    const uploadUrl = await this.s3.createPresignedPutUrl(
      storageKey,
      dto.mimeType,
      300,
    );

    return {
      file,
      uploadUrl,
      method: 'PUT' as const,
      headers: {
        'Content-Type': dto.mimeType,
      },
    };
  }

  async completeUpload(workspaceId: string, fileId: string, userId: string) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    const file = await this.prisma.fileObject.findFirst({
      where: { id: fileId, workspaceId },
      select: {
        id: true,
        uploaderId: true,
        storageKey: true,
        sizeBytes: true,
        status: true,
      },
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    if (file.uploaderId !== userId) {
      throw new ForbiddenException('Only the uploader can finalize this file');
    }

    let head;
    try {
      head = await this.s3.headObject(file.storageKey);
    } catch {
      throw new BadRequestException('Uploaded object was not found in storage');
    }

    if (
      head.contentLength <= 0 ||
      head.contentLength > MAX_UPLOAD_BYTES ||
      head.contentLength !== file.sizeBytes
    ) {
      throw new BadRequestException(
        'Uploaded object size does not match declared file size',
      );
    }

    return this.prisma.fileObject.update({
      where: { id: file.id },
      data: { status: 'READY' },
      select: {
        id: true,
        workspaceId: true,
        filename: true,
        mimeType: true,
        sizeBytes: true,
        storageKey: true,
        status: true,
        createdAt: true,
      },
    });
  }

  async getDownloadUrl(workspaceId: string, fileId: string, userId: string) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    const file = await this.prisma.fileObject.findFirst({
      where: { id: fileId, workspaceId },
      select: {
        id: true,
        filename: true,
        mimeType: true,
        sizeBytes: true,
        storageKey: true,
        status: true,
        post: {
          select: {
            id: true,
            deletedAt: true,
          },
        },
        message: {
          select: {
            id: true,
            deletedAt: true,
            room: {
              select: { id: true, type: true },
            },
          },
        },
      },
    });

    if (!file) {
      throw new NotFoundException('File not found');
    }

    if (file.post?.deletedAt || file.message?.deletedAt) {
      throw new NotFoundException('File not found');
    }

    if (file.status !== 'READY') {
      throw new BadRequestException('File is not ready for download');
    }

    if (
      file.message?.room &&
      (file.message.room.type === 'PRIVATE_CHANNEL' ||
        file.message.room.type === 'DM')
    ) {
      const participant = await this.prisma.roomParticipant.findUnique({
        where: {
          roomId_userId: { roomId: file.message.room.id, userId },
        },
        select: { id: true },
      });
      if (!participant) {
        throw new NotFoundException('File not found');
      }
    }

    const downloadUrl = await this.s3.createPresignedGetUrl(
      file.storageKey,
      file.filename,
      300,
    );

    return {
      fileId: file.id,
      filename: file.filename,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      downloadUrl,
    };
  }
}
