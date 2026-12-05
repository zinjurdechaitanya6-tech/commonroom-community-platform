import type { Namespace, Server, Socket } from 'socket.io';
import type { ApiClient, CreateMessagePayload } from './api-client';
import { createAuthMiddleware } from './auth';
import type { PresenceService } from './presence.service';
import type { SlidingWindowRateLimiter } from './rate-limit';

export interface AckResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export type AckCallback<T = unknown> = (response: AckResponse<T>) => void;

export interface GatewayDeps {
  jwtSecret: string;
  apiClient: ApiClient;
  presenceService: PresenceService;
  chatRateLimiter: SlidingWindowRateLimiter;
  typingRateLimiter: SlidingWindowRateLimiter;
  presenceRateLimiter: SlidingWindowRateLimiter;
}

function sendAck<T>(ack: unknown, response: AckResponse<T>): void {
  if (typeof ack === 'function') {
    (ack as AckCallback<T>)(response);
  }
}

function roomChannel(roomId: string): string {
  return `room:${roomId}`;
}

function validateRoomId(payload: unknown): string {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    typeof (payload as { roomId?: unknown }).roomId !== 'string' ||
    (payload as { roomId: string }).roomId.trim().length === 0
  ) {
    throw new Error('roomId is required');
  }
  return (payload as { roomId: string }).roomId.trim();
}

function attachRoomHandlers(socket: Socket, apiClient: ApiClient): void {
  socket.on('room:join', async (payload: unknown, ack?: unknown) => {
    try {
      const roomId = validateRoomId(payload);
      await apiClient.verifyRoomAccess(roomId, socket.data.token);
      await socket.join(roomChannel(roomId));
      sendAck(ack, { ok: true, data: { roomId } });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to join room';
      sendAck(ack, { ok: false, error: message });
    }
  });

  socket.on('room:leave', async (payload: unknown, ack?: unknown) => {
    try {
      const roomId = validateRoomId(payload);
      await socket.leave(roomChannel(roomId));
      sendAck(ack, { ok: true, data: { roomId } });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to leave room';
      sendAck(ack, { ok: false, error: message });
    }
  });
}

export function registerNamespaces(io: Server, deps: GatewayDeps): {
  chatNsp: Namespace;
  presenceNsp: Namespace;
  typingNsp: Namespace;
  notificationsNsp: Namespace;
} {
  const authMiddleware = createAuthMiddleware(deps.jwtSecret, deps.apiClient);

  // 1. /chat namespace
  const chatNsp = io.of('/chat');
  chatNsp.use(authMiddleware);
  chatNsp.on('connection', (socket: Socket) => {
    const userId = socket.data.userId as string;
    attachRoomHandlers(socket, deps.apiClient);

    socket.on('message:send', async (payload: unknown, ack?: unknown) => {
      try {
        if (!deps.chatRateLimiter.consume(`chat:${userId}`)) {
          sendAck(ack, { ok: false, error: 'Rate limit exceeded' });
          return;
        }

        const roomId = validateRoomId(payload);
        const raw = payload as CreateMessagePayload;
        const messageType = raw.type ?? 'TEXT';

        if (!['TEXT', 'IMAGE', 'FILE'].includes(messageType)) {
          sendAck(ack, { ok: false, error: 'Invalid message type' });
          return;
        }

        // Persist in PostgreSQL via apps/api BEFORE broadcasting
        const created = await deps.apiClient.createMessage(
          roomId,
          socket.data.token,
          {
            type: messageType,
            body: typeof raw.body === 'string' ? raw.body : undefined,
            ...(Array.isArray(raw.attachmentIds)
              ? { attachmentIds: raw.attachmentIds }
              : {}),
          },
        );

        chatNsp.to(roomChannel(roomId)).emit('message:created', created);
        sendAck(ack, { ok: true, data: created });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Failed to send message';
        sendAck(ack, { ok: false, error: message });
      }
    });
  });

  // 2. /typing namespace
  const typingNsp = io.of('/typing');
  typingNsp.use(authMiddleware);
  typingNsp.on('connection', (socket: Socket) => {
    const userId = socket.data.userId as string;
    attachRoomHandlers(socket, deps.apiClient);

    const handleTyping = async (
      isTyping: boolean,
      payload: unknown,
      ack?: unknown,
    ) => {
      try {
        if (!deps.typingRateLimiter.consume(`typing:${userId}`)) {
          sendAck(ack, { ok: false, error: 'Rate limit exceeded' });
          return;
        }

        const roomId = validateRoomId(payload);
        const channel = roomChannel(roomId);
        if (!socket.rooms.has(channel)) {
          sendAck(ack, {
            ok: false,
            error: 'Must join room before sending typing events',
          });
          return;
        }

        await deps.presenceService.setTyping(roomId, userId, isTyping);
        typingNsp.to(channel).emit('typing:update', {
          roomId,
          userId,
          isTyping,
        });
        sendAck(ack, { ok: true, data: { roomId, isTyping } });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Failed to update typing state';
        sendAck(ack, { ok: false, error: message });
      }
    };

    socket.on('typing:start', (payload: unknown, ack?: unknown) =>
      handleTyping(true, payload, ack),
    );
    socket.on('typing:stop', (payload: unknown, ack?: unknown) =>
      handleTyping(false, payload, ack),
    );
  });

  // 3. /presence namespace (per-room socket tracking, snapshots, and room-scoped transitions)
  const presenceNsp = io.of('/presence');
  presenceNsp.use(authMiddleware);
  presenceNsp.on('connection', async (socket: Socket) => {
    const userId = socket.data.userId as string;
    const joinedRooms = new Set<string>();

    const emitExpiredUsers = (roomId: string, expiredUserIds: string[]) => {
      for (const expiredUserId of expiredUserIds) {
        presenceNsp.to(roomChannel(roomId)).emit('presence:update', {
          roomId,
          userId: expiredUserId,
          status: 'offline',
        });
      }
    };

    socket.on('room:join', async (payload: unknown, ack?: unknown) => {
      try {
        const roomId = validateRoomId(payload);
        await deps.apiClient.verifyRoomAccess(roomId, socket.data.token);
        await socket.join(roomChannel(roomId));
        joinedRooms.add(roomId);

        const { becameOnlineInRoom, onlineUserIds, expiredUserIds } =
          await deps.presenceService.joinRoom(roomId, userId, socket.id);

        emitExpiredUsers(roomId, expiredUserIds);

        if (becameOnlineInRoom) {
          presenceNsp.to(roomChannel(roomId)).emit('presence:update', {
            roomId,
            userId,
            status: 'online',
          });
        }

        socket.emit('presence:snapshot', { roomId, onlineUserIds });
        sendAck(ack, { ok: true, data: { roomId, onlineUserIds } });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Unable to join room';
        sendAck(ack, { ok: false, error: message });
      }
    });

    socket.on('room:leave', async (payload: unknown, ack?: unknown) => {
      try {
        const roomId = validateRoomId(payload);
        await socket.leave(roomChannel(roomId));
        joinedRooms.delete(roomId);

        const { becameOfflineInRoom, expiredUserIds } =
          await deps.presenceService.leaveRoom(roomId, userId, socket.id);

        emitExpiredUsers(roomId, expiredUserIds);

        if (becameOfflineInRoom) {
          presenceNsp.to(roomChannel(roomId)).emit('presence:update', {
            roomId,
            userId,
            status: 'offline',
          });
        }

        sendAck(ack, { ok: true, data: { roomId } });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Unable to leave room';
        sendAck(ack, { ok: false, error: message });
      }
    });

    try {
      await deps.presenceService.heartbeat(userId, socket.id, joinedRooms);
    } catch {
      // Non-fatal on initial connect
    }

    socket.on('presence:heartbeat', async (_payload: unknown, ack?: unknown) => {
      try {
        if (!deps.presenceRateLimiter.consume(`presence:${userId}`)) {
          sendAck(ack, { ok: false, error: 'Rate limit exceeded' });
          return;
        }

        const { renewedOnlineRooms, expiredByRoom } =
          await deps.presenceService.heartbeat(
            userId,
            socket.id,
            joinedRooms,
          );

        for (const { roomId, expiredUserIds } of expiredByRoom) {
          emitExpiredUsers(roomId, expiredUserIds);
        }

        for (const roomId of renewedOnlineRooms) {
          presenceNsp.to(roomChannel(roomId)).emit('presence:update', {
            roomId,
            userId,
            status: 'online',
          });
        }

        sendAck(ack, { ok: true, data: { status: 'online' } });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Heartbeat failed';
        sendAck(ack, { ok: false, error: message });
      }
    });

    socket.on('disconnect', async () => {
      try {
        const { leftRooms } = await deps.presenceService.disconnect(
          userId,
          socket.id,
          joinedRooms,
        );
        for (const { roomId, becameOfflineInRoom, expiredUserIds } of leftRooms) {
          emitExpiredUsers(roomId, expiredUserIds);
          if (becameOfflineInRoom) {
            presenceNsp.to(roomChannel(roomId)).emit('presence:update', {
              roomId,
              userId,
              status: 'offline',
            });
          }
        }
      } catch {
        // Ignore disconnect cleanup errors during shutdown
      }
    });
  });

  // 4. /notifications namespace (private, server-derived notify:<userId> room only)
  const notificationsNsp = io.of('/notifications');
  notificationsNsp.use(authMiddleware);
  notificationsNsp.on('connection', async (socket: Socket) => {
    const userId = socket.data.userId as string;
    await socket.join(`notify:${userId}`);
  });

  return { chatNsp, presenceNsp, typingNsp, notificationsNsp };
}
