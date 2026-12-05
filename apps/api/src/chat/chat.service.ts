import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { RoomType } from '../generated/prisma/client';
import { PaginationQueryDto } from '../forum/dto/pagination-query.dto';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { MembershipService } from '../workspaces/membership.service';
import { CreateMessageDto } from './dto/create-message.dto';

const MESSAGE_INCLUDE = {
  author: {
    select: { id: true, username: true, displayName: true, avatarKey: true },
  },
  attachments: {
    select: {
      id: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      storageKey: true,
      status: true,
    },
  },
} as const;

export interface RoomAccessResult {
  allowed: true;
  roomId: string;
  workspaceId: string;
  type: RoomType;
  isArchived: boolean;
}

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly membershipService: MembershipService,
    @Optional() private readonly jobsService?: JobsService,
  ) {}

  async listWorkspaceRooms(workspaceId: string, userId: string) {
    await this.membershipService.requireWorkspaceMember(workspaceId, userId);

    return this.prisma.room.findMany({
      where: {
        workspaceId,
        isArchived: false,
        OR: [
          { type: 'PUBLIC_CHANNEL' },
          {
            type: { in: ['PRIVATE_CHANNEL', 'DM'] },
            participants: { some: { userId } },
          },
        ],
      },
      orderBy: [{ type: 'asc' }, { name: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        workspaceId: true,
        type: true,
        name: true,
        slug: true,
        description: true,
        isArchived: true,
        createdAt: true,
      },
    });
  }

  async verifyRoomAccess(
    roomId: string,
    userId: string,
  ): Promise<RoomAccessResult> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        workspaceId: true,
        type: true,
        isArchived: true,
      },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    await this.membershipService.requireResourceMember(
      room.workspaceId,
      userId,
      'Room not found',
    );

    if (room.type === 'PRIVATE_CHANNEL' || room.type === 'DM') {
      const participant = await this.prisma.roomParticipant.findUnique({
        where: {
          roomId_userId: { roomId: room.id, userId },
        },
        select: { id: true },
      });

      if (!participant) {
        throw new NotFoundException('Room not found');
      }
    }

    return {
      allowed: true,
      roomId: room.id,
      workspaceId: room.workspaceId,
      type: room.type,
      isArchived: room.isArchived,
    };
  }

  async listRoomMessages(
    roomId: string,
    userId: string,
    query: PaginationQueryDto,
  ) {
    await this.verifyRoomAccess(roomId, userId);

    const where = { roomId, deletedAt: null };
    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.message.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
        include: MESSAGE_INCLUDE,
      }),
      this.prisma.message.count({ where }),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  async createMessage(
    roomId: string,
    userId: string,
    dto: CreateMessageDto,
  ) {
    const access = await this.verifyRoomAccess(roomId, userId);

    if (access.isArchived) {
      throw new ForbiddenException('Room is archived');
    }

    const messageType = dto.type ?? 'TEXT';
    const trimmedBody = dto.body?.trim();
    const attachmentIds = [...new Set(dto.attachmentIds ?? [])];

    if (messageType === 'TEXT' && (!trimmedBody || trimmedBody.length === 0)) {
      throw new BadRequestException('TEXT messages require a non-empty body');
    }

    if (
      (messageType === 'IMAGE' || messageType === 'FILE') &&
      attachmentIds.length === 0
    ) {
      throw new BadRequestException(
        'IMAGE and FILE messages require at least one attachmentId',
      );
    }

    if (attachmentIds.length > 0) {
      const files = await this.prisma.fileObject.findMany({
        where: { id: { in: attachmentIds } },
        select: {
          id: true,
          workspaceId: true,
          uploaderId: true,
          status: true,
          postId: true,
          messageId: true,
        },
      });

      if (files.length !== attachmentIds.length) {
        throw new BadRequestException('One or more attachments were not found');
      }

      for (const file of files) {
        if (file.uploaderId !== userId) {
          throw new ForbiddenException(
            'You can only attach files that you uploaded',
          );
        }
        if (file.workspaceId !== access.workspaceId) {
          throw new BadRequestException(
            'Attachments must belong to the same workspace',
          );
        }
        if (file.status !== 'READY') {
          throw new BadRequestException('All attachments must be READY');
        }
        if (file.postId !== null || file.messageId !== null) {
          throw new BadRequestException(
            'Attachment is already linked to another record',
          );
        }
      }
    }

    const createdMessage = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          roomId: access.roomId,
          authorId: userId,
          type: messageType,
          body: trimmedBody ?? null,
        },
        select: { id: true },
      });

      if (attachmentIds.length > 0) {
        const updated = await tx.fileObject.updateMany({
          where: {
            id: { in: attachmentIds },
            workspaceId: access.workspaceId,
            uploaderId: userId,
            status: 'READY',
            postId: null,
            messageId: null,
          },
          data: { messageId: created.id },
        });

        if (updated.count !== attachmentIds.length) {
          throw new BadRequestException(
            'Unable to attach one or more files to this message',
          );
        }
      }

      return tx.message.findUniqueOrThrow({
        where: { id: created.id },
        include: MESSAGE_INCLUDE,
      });
    });

    await this.jobsService?.enqueueNotification({
      kind: 'MESSAGE_CREATED',
      messageId: createdMessage.id,
      roomId: access.roomId,
      workspaceId: access.workspaceId,
      actorId: userId,
    });

    // Send message.created webhooks ONLY for public channels; never private/DM rooms
    if (access.type === 'PUBLIC_CHANNEL') {
      await this.jobsService?.enqueueWebhookDelivery({
        workspaceId: access.workspaceId,
        eventType: 'MESSAGE_CREATED',
        eventId: createdMessage.id,
        payload: {
          messageId: createdMessage.id,
          roomId: access.roomId,
          authorId: createdMessage.authorId,
          type: createdMessage.type,
          body: createdMessage.body,
          createdAt: createdMessage.createdAt.toISOString(),
        },
      });
    }

    return createdMessage;
  }
}
