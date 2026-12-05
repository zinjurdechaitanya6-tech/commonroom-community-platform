import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import type { ApiClient, CreatedMessage } from './api-client';
import { verifySocketToken } from './auth';
import { registerNamespaces } from './gateway';
import { PresenceService, type RedisStateClient } from './presence.service';
import { SlidingWindowRateLimiter } from './rate-limit';

const JWT_SECRET = 'ws-test-secret-at-least-32-characters';

class InMemoryRedisState implements RedisStateClient {
  readonly kv = new Map<string, { value: string; ttl?: number }>();
  readonly zsets = new Map<string, Map<string, number>>();

  async zadd(key: string, score: number, member: string): Promise<number> {
    let zset = this.zsets.get(key);
    if (!zset) {
      zset = new Map<string, number>();
      this.zsets.set(key, zset);
    }
    const isNew = !zset.has(member);
    zset.set(member, score);
    return isNew ? 1 : 0;
  }

  async zrem(key: string, ...members: string[]): Promise<number> {
    const zset = this.zsets.get(key);
    if (!zset) return 0;
    let removed = 0;
    for (const m of members) {
      if (zset.delete(m)) removed++;
    }
    return removed;
  }

  async zcard(key: string): Promise<number> {
    return this.zsets.get(key)?.size ?? 0;
  }

  async zrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
  ): Promise<string[]> {
    const zset = this.zsets.get(key);
    if (!zset) return [];
    const minVal = min === '-inf' ? -Infinity : Number(min);
    const maxVal = max === '+inf' ? Infinity : Number(max);
    const out: string[] = [];
    for (const [member, score] of zset.entries()) {
      if (score >= minVal && score <= maxVal) {
        out.push(member);
      }
    }
    return out;
  }

  async zremrangebyscore(
    key: string,
    min: number | string,
    max: number | string,
  ): Promise<number> {
    const zset = this.zsets.get(key);
    if (!zset) return 0;
    const minVal = min === '-inf' ? -Infinity : Number(min);
    const maxVal = max === '+inf' ? Infinity : Number(max);
    let removed = 0;
    for (const [member, score] of zset.entries()) {
      if (score >= minVal && score <= maxVal) {
        zset.delete(member);
        removed++;
      }
    }
    return removed;
  }

  async expire(_key: string, _seconds: number): Promise<number> {
    return 1;
  }

  async get(key: string): Promise<string | null> {
    return this.kv.get(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    _mode: 'EX',
    seconds: number,
  ): Promise<'OK'> {
    this.kv.set(key, { value, ttl: seconds });
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let count = 0;
    for (const k of keys) {
      if (this.kv.delete(k)) count++;
      if (this.zsets.delete(k)) count++;
    }
    return count;
  }
}

function makeFakeNamespace() {
  const middlewares: Array<(socket: unknown, next: (err?: Error) => void) => void> = [];
  const handlers: Record<string, (socket: unknown) => Promise<void> | void> = {};
  const emitted: Array<{ room?: string; event: string; payload: unknown }> = [];

  return {
    middlewares,
    handlers,
    emitted,
    use(fn: (socket: unknown, next: (err?: Error) => void) => void) {
      middlewares.push(fn);
    },
    on(event: string, fn: (socket: unknown) => Promise<void> | void) {
      handlers[event] = fn;
    },
    to(room: string) {
      return {
        emit(event: string, payload: unknown) {
          emitted.push({ room, event, payload });
        },
      };
    },
    emit(event: string, payload: unknown) {
      emitted.push({ event, payload });
    },
  };
}

function makeFakeSocket(id: string, userId: string, token: string) {
  const listeners: Record<string, (...args: unknown[]) => unknown> = {};
  const directEmitted: Array<{ event: string; payload: unknown }> = [];
  const rooms = new Set<string>([id]);
  return {
    id,
    data: { userId, token },
    rooms,
    directEmitted,
    handshake: { auth: { token } },
    on(event: string, fn: (...args: unknown[]) => unknown) {
      listeners[event] = fn;
    },
    emit(event: string, payload: unknown) {
      directEmitted.push({ event, payload });
    },
    async join(room: string) {
      rooms.add(room);
    },
    async leave(room: string) {
      rooms.delete(room);
    },
    async trigger(event: string, ...args: unknown[]) {
      const fn = listeners[event];
      if (!fn) throw new Error(`No handler for ${event}`);
      return fn(...args);
    },
  };
}

function makeTestApiClient(): ApiClient {
  return {
    getMe: async () => ({
      id: 'user_1',
      email: 'a@example.com',
      username: 'alice',
      displayName: 'Alice',
      avatarKey: null,
    }),
    verifyRoomAccess: async (roomId) => {
      if (roomId === 'room_secret') {
        throw new Error('Room not found');
      }
      return {
        allowed: true,
        roomId,
        workspaceId: 'ws_1',
        type: 'PUBLIC_CHANNEL',
        isArchived: false,
      };
    },
    createMessage: async (roomId, _token, payload) => ({
      id: 'msg_1',
      roomId,
      authorId: 'user_1',
      type: payload.type ?? 'TEXT',
      body: payload.body ?? null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      author: {
        id: 'user_1',
        username: 'alice',
        displayName: 'Alice',
        avatarKey: null,
      },
    }),
  };
}

describe('Step 5 WebSocket Service', () => {
  it('rejects missing, invalid, expired, and deleted-user JWTs on handshake and derives userId from sub', async () => {
    const validApiClient = makeTestApiClient();

    await assert.rejects(
      () => verifySocketToken(undefined, JWT_SECRET, validApiClient),
      /Unauthorized/,
    );
    await assert.rejects(
      () => verifySocketToken('not-a-jwt', JWT_SECRET, validApiClient),
      /Unauthorized/,
    );

    const expiredToken = jwt.sign({ sub: 'user_1' }, JWT_SECRET, {
      expiresIn: -10,
    });
    await assert.rejects(
      () => verifySocketToken(expiredToken, JWT_SECRET, validApiClient),
      /Unauthorized/,
    );

    const deletedApiClient = {
      getMe: async () => {
        throw new Error('Unauthorized');
      },
    } as unknown as ApiClient;
    const validToken = jwt.sign({ sub: 'user_1' }, JWT_SECRET, {
      expiresIn: '15m',
    });
    await assert.rejects(
      () => verifySocketToken(validToken, JWT_SECRET, deletedApiClient),
      /Unauthorized/,
    );

    const auth = await verifySocketToken(validToken, JWT_SECRET, validApiClient);
    assert.equal(auth.userId, 'user_1');
  });

  it('checks room access on room:join and only broadcasts message:created after API write succeeds', async () => {
    const chatNsp = makeFakeNamespace();
    const presenceNsp = makeFakeNamespace();
    const typingNsp = makeFakeNamespace();
    const notificationsNsp = makeFakeNamespace();
    const fakeIo = {
      of: (name: string) =>
        name === '/chat'
          ? chatNsp
          : name === '/presence'
            ? presenceNsp
            : name === '/typing'
              ? typingNsp
              : notificationsNsp,
    } as unknown as import('socket.io').Server;

    let allowJoin = false;
    let shouldPersistFail = true;
    const callOrder: string[] = [];

    const apiClient: ApiClient = {
      ...makeTestApiClient(),
      verifyRoomAccess: async (roomId) => {
        if (!allowJoin) throw new Error('Room not found');
        return {
          allowed: true,
          roomId,
          workspaceId: 'ws_1',
          type: 'PRIVATE_CHANNEL',
          isArchived: false,
        };
      },
      createMessage: async (roomId, _token, payload) => {
        callOrder.push('api.createMessage');
        if (shouldPersistFail) throw new Error('Room is archived');
        return {
          id: 'msg_1',
          roomId,
          authorId: 'user_1',
          type: payload.type ?? 'TEXT',
          body: payload.body ?? null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          author: {
            id: 'user_1',
            username: 'alice',
            displayName: 'Alice',
            avatarKey: null,
          },
        } satisfies CreatedMessage;
      },
    };

    const redis = new InMemoryRedisState();
    registerNamespaces(fakeIo, {
      jwtSecret: JWT_SECRET,
      apiClient,
      presenceService: new PresenceService(redis, 60, 5),
      chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
      typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
      presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
    });

    const socket = makeFakeSocket('sock_1', 'user_1', 'tok_1');
    chatNsp.handlers.connection(socket);

    let ackRes: unknown;
    await socket.trigger('room:join', { roomId: 'room_priv' }, (r: unknown) => {
      ackRes = r;
    });
    assert.deepEqual(ackRes, { ok: false, error: 'Room not found' });

    allowJoin = true;
    await socket.trigger('room:join', { roomId: 'room_priv' }, (r: unknown) => {
      ackRes = r;
    });
    assert.deepEqual(ackRes, { ok: true, data: { roomId: 'room_priv' } });

    await socket.trigger(
      'message:send',
      { roomId: 'room_priv', type: 'TEXT', body: 'Hello' },
      (r: unknown) => {
        ackRes = r;
      },
    );
    assert.deepEqual(ackRes, { ok: false, error: 'Room is archived' });
    assert.equal(chatNsp.emitted.length, 0);

    shouldPersistFail = false;
    await socket.trigger(
      'message:send',
      { roomId: 'room_priv', type: 'TEXT', body: 'Hello' },
      (r: unknown) => {
        ackRes = r;
      },
    );
    assert.equal((ackRes as { ok: boolean }).ok, true);
    assert.equal(callOrder[0], 'api.createMessage');
    assert.equal(chatNsp.emitted[0]?.event, 'message:created');
  });

  it('provides room presence snapshots, makes repeated joins idempotent, and handles multiple sockets in one room', async () => {
    const chatNsp = makeFakeNamespace();
    const presenceNsp = makeFakeNamespace();
    const typingNsp = makeFakeNamespace();
    const notificationsNsp = makeFakeNamespace();
    const fakeIo = {
      of: (name: string) =>
        name === '/chat'
          ? chatNsp
          : name === '/presence'
            ? presenceNsp
            : name === '/typing'
              ? typingNsp
              : notificationsNsp,
    } as unknown as import('socket.io').Server;

    const redis = new InMemoryRedisState();
    registerNamespaces(fakeIo, {
      jwtSecret: JWT_SECRET,
      apiClient: makeTestApiClient(),
      presenceService: new PresenceService(redis, 60, 5),
      chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
      typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
      presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
    });

    const sockA = makeFakeSocket('sock_a', 'user_1', 'tok_1');
    const sockB = makeFakeSocket('sock_b', 'user_1', 'tok_1');
    const sock2 = makeFakeSocket('sock_2', 'user_2', 'tok_2');

    await presenceNsp.handlers.connection(sockA);
    await presenceNsp.handlers.connection(sockB);
    await presenceNsp.handlers.connection(sock2);

    // 1. sockA joins room_1 -> emits online once and gets snapshot ['user_1']
    let ackRes: unknown;
    await sockA.trigger('room:join', { roomId: 'room_1' }, (r: unknown) => {
      ackRes = r;
    });
    assert.deepEqual(ackRes, {
      ok: true,
      data: { roomId: 'room_1', onlineUserIds: ['user_1'] },
    });
    assert.deepEqual(sockA.directEmitted[0], {
      event: 'presence:snapshot',
      payload: { roomId: 'room_1', onlineUserIds: ['user_1'] },
    });
    assert.equal(presenceNsp.emitted.length, 1);
    assert.deepEqual(presenceNsp.emitted[0], {
      room: 'room:room_1',
      event: 'presence:update',
      payload: { roomId: 'room_1', userId: 'user_1', status: 'online' },
    });

    // 2. Repeated join by sockA is idempotent (no duplicate online broadcast)
    await sockA.trigger('room:join', { roomId: 'room_1' }, (r: unknown) => {
      ackRes = r;
    });
    assert.equal(presenceNsp.emitted.length, 1);

    // 3. sockB (second socket for user_1) joins room_1 -> no duplicate online broadcast
    await sockB.trigger('room:join', { roomId: 'room_1' }, (r: unknown) => {
      ackRes = r;
    });
    assert.equal(presenceNsp.emitted.length, 1);

    // 4. user_2 joins room_1 -> snapshot contains ['user_1', 'user_2']
    await sock2.trigger('room:join', { roomId: 'room_1' }, (r: unknown) => {
      ackRes = r;
    });
    assert.deepEqual(sock2.directEmitted[0], {
      event: 'presence:snapshot',
      payload: { roomId: 'room_1', onlineUserIds: ['user_1', 'user_2'] },
    });
    assert.equal(presenceNsp.emitted.length, 2);

    // 5. sockA leaves room_1 while sockB is still in room_1 -> NO offline broadcast
    await sockA.trigger('room:leave', { roomId: 'room_1' });
    assert.equal(presenceNsp.emitted.length, 2);

    // 6. sockB disconnects -> user_1's last socket in room_1 leaves -> emits offline
    await sockB.trigger('disconnect');
    assert.equal(presenceNsp.emitted.length, 3);
    assert.deepEqual(presenceNsp.emitted[2], {
      room: 'room:room_1',
      event: 'presence:update',
      payload: { roomId: 'room_1', userId: 'user_1', status: 'offline' },
    });
  });

  it('emits offline in a left room even while user remains online in another room', async () => {
    const chatNsp = makeFakeNamespace();
    const presenceNsp = makeFakeNamespace();
    const typingNsp = makeFakeNamespace();
    const notificationsNsp = makeFakeNamespace();
    const fakeIo = {
      of: (name: string) =>
        name === '/chat'
          ? chatNsp
          : name === '/presence'
            ? presenceNsp
            : name === '/typing'
              ? typingNsp
              : notificationsNsp,
    } as unknown as import('socket.io').Server;

    const redis = new InMemoryRedisState();
    registerNamespaces(fakeIo, {
      jwtSecret: JWT_SECRET,
      apiClient: makeTestApiClient(),
      presenceService: new PresenceService(redis, 60, 5),
      chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
      typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
      presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
    });

    const sock1 = makeFakeSocket('sock_1', 'user_1', 'tok_1');
    await presenceNsp.handlers.connection(sock1);

    await sock1.trigger('room:join', { roomId: 'room_1' });
    await sock1.trigger('room:join', { roomId: 'room_2' });

    // Leave room_1 while still active in room_2
    await sock1.trigger('room:leave', { roomId: 'room_1' });

    const offlineEvents = presenceNsp.emitted.filter(
      (e) =>
        e.event === 'presence:update' &&
        (e.payload as { status: string }).status === 'offline',
    );
    assert.equal(offlineEvents.length, 1);
    assert.deepEqual(offlineEvents[0], {
      room: 'room:room_1',
      event: 'presence:update',
      payload: { roomId: 'room_1', userId: 'user_1', status: 'offline' },
    });
  });

  it('evicts stale room leases on expiry and emits offline for crashed users', async () => {
    let now = 1_000_000;
    const chatNsp = makeFakeNamespace();
    const presenceNsp = makeFakeNamespace();
    const typingNsp = makeFakeNamespace();
    const notificationsNsp = makeFakeNamespace();
    const fakeIo = {
      of: (name: string) =>
        name === '/chat'
          ? chatNsp
          : name === '/presence'
            ? presenceNsp
            : name === '/typing'
              ? typingNsp
              : notificationsNsp,
    } as unknown as import('socket.io').Server;

    const redis = new InMemoryRedisState();
    const presenceService = new PresenceService(redis, 60, 5, () => now);
    registerNamespaces(fakeIo, {
      jwtSecret: JWT_SECRET,
      apiClient: makeTestApiClient(),
      presenceService,
      chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
      typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
      presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
    });

    const crashedSock = makeFakeSocket('sock_crashed', 'user_crashed', 'tok_c');
    const liveSock = makeFakeSocket('sock_live', 'user_live', 'tok_l');

    await presenceNsp.handlers.connection(crashedSock);
    await crashedSock.trigger('room:join', { roomId: 'room_1' });

    // Advance time to t = 1_030_000: liveSock joins room_1 (both online)
    now = 1_030_000;
    await presenceNsp.handlers.connection(liveSock);
    await liveSock.trigger('room:join', { roomId: 'room_1' });

    // Advance time to t = 1_065_000: crashedSock's lease expired at 1_060_000
    now = 1_065_000;
    await liveSock.trigger('presence:heartbeat');

    const offlineForCrashed = presenceNsp.emitted.find(
      (e) =>
        e.room === 'room:room_1' &&
        e.event === 'presence:update' &&
        (e.payload as { userId: string; status: string }).userId ===
          'user_crashed' &&
        (e.payload as { userId: string; status: string }).status === 'offline',
    );
    assert.ok(offlineForCrashed);

    // New joiner sees only user_live in room_1 snapshot
    const newSock = makeFakeSocket('sock_new', 'user_new', 'tok_n');
    await presenceNsp.handlers.connection(newSock);
    let ackRes: unknown;
    await newSock.trigger('room:join', { roomId: 'room_1' }, (r: unknown) => {
      ackRes = r;
    });
    assert.deepEqual(
      (ackRes as { data: { onlineUserIds: string[] } }).data.onlineUserIds.sort(),
      ['user_live', 'user_new'],
    );
  });

  it('renews same-user room lease after TTL elapses without leaving peers in offline state', async () => {
    let now = 1_000_000;
    const chatNsp = makeFakeNamespace();
    const presenceNsp = makeFakeNamespace();
    const typingNsp = makeFakeNamespace();
    const notificationsNsp = makeFakeNamespace();
    const fakeIo = {
      of: (name: string) =>
        name === '/chat'
          ? chatNsp
          : name === '/presence'
            ? presenceNsp
            : name === '/typing'
              ? typingNsp
              : notificationsNsp,
    } as unknown as import('socket.io').Server;

    const redis = new InMemoryRedisState();
    const presenceService = new PresenceService(redis, 60, 5, () => now);
    registerNamespaces(fakeIo, {
      jwtSecret: JWT_SECRET,
      apiClient: makeTestApiClient(),
      presenceService,
      chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
      typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
      presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
    });

    const sock1 = makeFakeSocket('sock_1', 'user_1', 'tok_1');
    await presenceNsp.handlers.connection(sock1);
    await sock1.trigger('room:join', { roomId: 'room_1' });

    // Advance past the 60s TTL while sock_1 stays connected, then send heartbeat
    now = 1_065_000;
    let ackRes: unknown;
    await sock1.trigger('presence:heartbeat', {}, (r: unknown) => {
      ackRes = r;
    });
    assert.deepEqual(ackRes, { ok: true, data: { status: 'online' } });

    const user1Events = presenceNsp.emitted.filter(
      (e) =>
        e.room === 'room:room_1' &&
        e.event === 'presence:update' &&
        (e.payload as { userId: string }).userId === 'user_1',
    );
    assert.equal(
      user1Events.some(
        (e) => (e.payload as { status: string }).status === 'offline',
      ),
      false,
    );
    assert.equal(
      (user1Events[user1Events.length - 1]?.payload as { status: string })
        .status,
      'online',
    );

    // Another user joining room_1 sees user_1 online in the snapshot
    const sock2 = makeFakeSocket('sock_2', 'user_2', 'tok_2');
    await presenceNsp.handlers.connection(sock2);
    let joinAck: unknown;
    await sock2.trigger('room:join', { roomId: 'room_1' }, (r: unknown) => {
      joinAck = r;
    });
    assert.deepEqual(
      (joinAck as { data: { onlineUserIds: string[] } }).data.onlineUserIds.sort(),
      ['user_1', 'user_2'],
    );
  });

  it('joins /notifications sockets to server-derived notify:<userId> room and rejects client room selection', async () => {
    const chatNsp = makeFakeNamespace();
    const presenceNsp = makeFakeNamespace();
    const typingNsp = makeFakeNamespace();
    const notificationsNsp = makeFakeNamespace();
    const fakeIo = {
      of: (name: string) =>
        name === '/chat'
          ? chatNsp
          : name === '/presence'
            ? presenceNsp
            : name === '/typing'
              ? typingNsp
              : notificationsNsp,
    } as unknown as import('socket.io').Server;

    const redis = new InMemoryRedisState();
    registerNamespaces(fakeIo, {
      jwtSecret: JWT_SECRET,
      apiClient: makeTestApiClient(),
      presenceService: new PresenceService(redis, 60, 5),
      chatRateLimiter: new SlidingWindowRateLimiter(20, 10_000),
      typingRateLimiter: new SlidingWindowRateLimiter(30, 10_000),
      presenceRateLimiter: new SlidingWindowRateLimiter(10, 10_000),
    });

    const sock = makeFakeSocket('sock_n1', 'user_1', 'tok_1');
    await notificationsNsp.handlers.connection(sock);

    assert.equal(sock.rooms.has('notify:user_1'), true);
    await assert.rejects(
      () => sock.trigger('room:join', { roomId: 'notify:user_other' }),
      /No handler for room:join/,
    );
  });

  it('enforces sliding-window rate limits for chat events', () => {
    let now = 1000;
    const limiter = new SlidingWindowRateLimiter(2, 5000, () => now);
    assert.equal(limiter.consume('chat:user_1'), true);
    assert.equal(limiter.consume('chat:user_1'), true);
    assert.equal(limiter.consume('chat:user_1'), false);
    now += 5001;
    assert.equal(limiter.consume('chat:user_1'), true);
  });
});
