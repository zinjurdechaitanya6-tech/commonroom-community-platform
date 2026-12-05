export interface RedisStateClient {
  zadd(key: string, score: number, member: string): Promise<number>;
  zrem(key: string, ...members: string[]): Promise<number>;
  zcard(key: string): Promise<number>;
  zrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
  ): Promise<string[]>;
  zremrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
  ): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    mode: 'EX',
    seconds: number,
  ): Promise<'OK' | null>;
  del(...keys: string[]): Promise<number>;
}

export class PresenceService {
  constructor(
    private readonly redis: RedisStateClient,
    private readonly presenceTtlSeconds: number,
    private readonly typingTtlSeconds: number,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async heartbeat(
    userId: string,
    socketId: string,
    joinedRooms: Iterable<string> = [],
  ): Promise<{
    transitionedToOnline: boolean;
    renewedOnlineRooms: string[];
    expiredByRoom: Array<{ roomId: string; expiredUserIds: string[] }>;
  }> {
    const socketsKey = this.socketsKey(userId);
    const userKey = this.userKey(userId);
    const now = this.nowFn();
    const expiresAt = now + this.presenceTtlSeconds * 1000;

    await this.redis.zremrangebyscore(socketsKey, '-inf', now);

    const existingStatus = await this.redis.get(userKey);
    await this.redis.zadd(socketsKey, expiresAt, socketId);
    await this.redis.expire(socketsKey, this.presenceTtlSeconds);
    await this.redis.set(userKey, 'online', 'EX', this.presenceTtlSeconds);

    const renewedOnlineRooms: string[] = [];
    const expiredByRoom: Array<{ roomId: string; expiredUserIds: string[] }> =
      [];
    for (const roomId of joinedRooms) {
      const roomSocketsKey = this.roomSocketsKey(roomId, userId);
      const roomUsersKey = this.roomUsersKey(roomId);

      // Check whether this user currently has a non-expired lease in the room
      const activeUsers = await this.redis.zrangebyscore(
        roomUsersKey,
        now + 1,
        '+inf',
      );
      const hadActiveLease = activeUsers.includes(userId);

      // Renew this user's lease BEFORE pruning expired users so we don't evict ourselves
      await this.redis.zremrangebyscore(roomSocketsKey, '-inf', now);
      await this.redis.zadd(roomSocketsKey, expiresAt, socketId);
      await this.redis.expire(roomSocketsKey, this.presenceTtlSeconds);
      await this.redis.zadd(roomUsersKey, expiresAt, userId);
      await this.redis.expire(roomUsersKey, this.presenceTtlSeconds);

      if (!hadActiveLease) {
        renewedOnlineRooms.push(roomId);
      }

      // Prune stale leases of other users in the room
      const expiredUserIds = await this.pruneExpiredRoomUsers(roomId, now);
      if (expiredUserIds.length > 0) {
        expiredByRoom.push({ roomId, expiredUserIds });
      }
    }

    return {
      transitionedToOnline: existingStatus !== 'online',
      renewedOnlineRooms,
      expiredByRoom,
    };
  }

  async joinRoom(
    roomId: string,
    userId: string,
    socketId: string,
  ): Promise<{
    becameOnlineInRoom: boolean;
    onlineUserIds: string[];
    expiredUserIds: string[];
  }> {
    const now = this.nowFn();
    const expiresAt = now + this.presenceTtlSeconds * 1000;
    const roomSocketsKey = this.roomSocketsKey(roomId, userId);
    const roomUsersKey = this.roomUsersKey(roomId);

    const expiredUserIds = await this.pruneExpiredRoomUsers(roomId, now);
    await this.redis.zremrangebyscore(roomSocketsKey, '-inf', now);
    const activeInRoomBefore = await this.redis.zcard(roomSocketsKey);

    await this.redis.zadd(roomSocketsKey, expiresAt, socketId);
    await this.redis.expire(roomSocketsKey, this.presenceTtlSeconds);

    await this.redis.zadd(roomUsersKey, expiresAt, userId);
    await this.redis.expire(roomUsersKey, this.presenceTtlSeconds);

    const onlineUserIds = await this.redis.zrangebyscore(
      roomUsersKey,
      now + 1,
      '+inf',
    );

    return {
      becameOnlineInRoom: activeInRoomBefore === 0,
      onlineUserIds,
      expiredUserIds,
    };
  }

  async leaveRoom(
    roomId: string,
    userId: string,
    socketId: string,
  ): Promise<{ becameOfflineInRoom: boolean; expiredUserIds: string[] }> {
    const now = this.nowFn();
    const roomSocketsKey = this.roomSocketsKey(roomId, userId);
    const roomUsersKey = this.roomUsersKey(roomId);

    await this.redis.zrem(roomSocketsKey, socketId);
    await this.redis.zremrangebyscore(roomSocketsKey, '-inf', now);
    const remainingInRoom = await this.redis.zcard(roomSocketsKey);

    let becameOfflineInRoom = false;
    if (remainingInRoom === 0) {
      await this.redis.del(roomSocketsKey);
      const removed = await this.redis.zrem(roomUsersKey, userId);
      becameOfflineInRoom = removed > 0;
    }

    const expiredUserIds = await this.pruneExpiredRoomUsers(roomId, now);

    return {
      becameOfflineInRoom,
      expiredUserIds,
    };
  }

  async disconnect(
    userId: string,
    socketId: string,
    joinedRooms: Iterable<string> = [],
  ): Promise<{
    transitionedToOffline: boolean;
    leftRooms: Array<{
      roomId: string;
      becameOfflineInRoom: boolean;
      expiredUserIds: string[];
    }>;
  }> {
    const socketsKey = this.socketsKey(userId);
    const userKey = this.userKey(userId);
    const now = this.nowFn();

    const leftRooms: Array<{
      roomId: string;
      becameOfflineInRoom: boolean;
      expiredUserIds: string[];
    }> = [];

    for (const roomId of joinedRooms) {
      const result = await this.leaveRoom(roomId, userId, socketId);
      leftRooms.push({ roomId, ...result });
    }

    await this.redis.zrem(socketsKey, socketId);
    await this.redis.zremrangebyscore(socketsKey, '-inf', now);
    const remaining = await this.redis.zcard(socketsKey);

    if (remaining === 0) {
      await this.redis.del(userKey, socketsKey);
      return { transitionedToOffline: true, leftRooms };
    }

    return { transitionedToOffline: false, leftRooms };
  }

  async setTyping(
    roomId: string,
    userId: string,
    isTyping: boolean,
  ): Promise<void> {
    const key = this.typingKey(roomId, userId);
    if (isTyping) {
      await this.redis.set(key, '1', 'EX', this.typingTtlSeconds);
    } else {
      await this.redis.del(key);
    }
  }

  private async pruneExpiredRoomUsers(
    roomId: string,
    now: number,
  ): Promise<string[]> {
    const roomUsersKey = this.roomUsersKey(roomId);
    const expiredUserIds = await this.redis.zrangebyscore(
      roomUsersKey,
      '-inf',
      now,
    );
    if (expiredUserIds.length > 0) {
      await this.redis.zremrangebyscore(roomUsersKey, '-inf', now);
      await this.redis.del(
        ...expiredUserIds.map((uid) => this.roomSocketsKey(roomId, uid)),
      );
    }
    return expiredUserIds;
  }

  private socketsKey(userId: string): string {
    return `presence:sockets:${userId}`;
  }

  private userKey(userId: string): string {
    return `presence:user:${userId}`;
  }

  private roomSocketsKey(roomId: string, userId: string): string {
    return `presence:room:sockets:${roomId}:${userId}`;
  }

  private roomUsersKey(roomId: string): string {
    return `presence:room:users:${roomId}`;
  }

  private typingKey(roomId: string, userId: string): string {
    return `typing:${roomId}:${userId}`;
  }
}
