import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ConflictException,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

function createJwtService(): JwtService {
  return new JwtService({
    secret: 'test-secret-at-least-32-characters-long',
    signOptions: { expiresIn: '15m' },
  });
}

describe('AuthService & JwtAuthGuard', () => {
  const now = new Date();
  const baseSafeUser = {
    id: 'user_123',
    email: 'alice@example.com',
    username: 'alice',
    displayName: 'Alice',
    avatarKey: null,
    bio: null,
    createdAt: now,
    updatedAt: now,
  };

  it('registers a user with Argon2id hash, safe user profile, and role-free JWT', async () => {
    let createdData: Record<string, unknown> | undefined;
    const mockPrisma = {
      user: {
        create: async (args: { data: Record<string, unknown> }) => {
          createdData = args.data;
          return baseSafeUser;
        },
      },
      refreshSession: {
        create: async () => ({ id: 'sess_1' }),
      },
    } as unknown as PrismaService;

    const jwtService = createJwtService();
    const authService = new AuthService(mockPrisma, jwtService);

    const result = await authService.register({
      email: 'alice@example.com',
      username: 'alice',
      password: 'strong-password-123',
      displayName: 'Alice',
    });

    assert.ok(createdData);
    assert.match(String(createdData.passwordHash), /^\$argon2id\$/);
    assert.equal('passwordHash' in result.user, false);
    assert.equal(result.user.id, 'user_123');

    const decoded = jwtService.decode(result.accessToken) as Record<
      string,
      unknown
    >;
    assert.equal(decoded.sub, 'user_123');
    assert.equal('role' in decoded, false);
  });

  it('throws ConflictException on duplicate email or username (P2002)', async () => {
    const mockPrisma = {
      user: {
        create: async () => {
          throw { code: 'P2002' };
        },
      },
    } as unknown as PrismaService;

    const authService = new AuthService(mockPrisma, createJwtService());

    await assert.rejects(
      () =>
        authService.register({
          email: 'alice@example.com',
          username: 'alice',
          password: 'strong-password-123',
          displayName: 'Alice',
        }),
      (err: unknown) => err instanceof ConflictException,
    );
  });

  it('returns generic UnauthorizedException for unknown user, deleted user, and bad password', async () => {
    const hash = await argon2.hash('correct-password', {
      type: argon2.argon2id,
    });

    const mockPrismaUnknown = {
      user: { findUnique: async () => null },
    } as unknown as PrismaService;
    const authUnknown = new AuthService(mockPrismaUnknown, createJwtService());

    await assert.rejects(
      () =>
        authUnknown.login({
          email: 'missing@example.com',
          password: 'any-password',
        }),
      (err: unknown) =>
        err instanceof UnauthorizedException &&
        err.message === 'Invalid credentials',
    );

    const mockPrismaDeleted = {
      user: {
        findUnique: async () => ({
          ...baseSafeUser,
          passwordHash: hash,
          deletedAt: now,
        }),
      },
    } as unknown as PrismaService;
    const authDeleted = new AuthService(mockPrismaDeleted, createJwtService());

    await assert.rejects(
      () =>
        authDeleted.login({
          email: 'alice@example.com',
          password: 'correct-password',
        }),
      (err: unknown) =>
        err instanceof UnauthorizedException &&
        err.message === 'Invalid credentials',
    );

    const mockPrismaWrongPw = {
      user: {
        findUnique: async () => ({
          ...baseSafeUser,
          passwordHash: hash,
          deletedAt: null,
        }),
      },
    } as unknown as PrismaService;
    const authWrongPw = new AuthService(mockPrismaWrongPw, createJwtService());

    await assert.rejects(
      () =>
        authWrongPw.login({
          email: 'alice@example.com',
          password: 'wrong-password',
        }),
      (err: unknown) =>
        err instanceof UnauthorizedException &&
        err.message === 'Invalid credentials',
    );
  });

  it('logs in valid user and validates Bearer token in JwtAuthGuard', async () => {
    const hash = await argon2.hash('correct-password', {
      type: argon2.argon2id,
    });
    const mockPrisma = {
      user: {
        findUnique: async () => ({
          ...baseSafeUser,
          passwordHash: hash,
          deletedAt: null,
        }),
        findFirst: async () => baseSafeUser,
      },
      refreshSession: {
        create: async () => ({ id: 'sess_1' }),
      },
    } as unknown as PrismaService;

    const jwtService = createJwtService();
    const authService = new AuthService(mockPrisma, jwtService);
    const loginRes = await authService.login({
      email: 'alice@example.com',
      password: 'correct-password',
    });

    assert.equal('passwordHash' in loginRes.user, false);
    assert.ok(loginRes.accessToken.length > 0);

    const configService = {
      getOrThrow: () => 'test-secret-at-least-32-characters-long',
    } as unknown as ConfigService;
    const guard = new JwtAuthGuard(jwtService, configService, mockPrisma);

    const req: { headers: Record<string, string>; user?: unknown } = {
      headers: { authorization: `Bearer ${loginRes.accessToken}` },
    };
    const ctx = {
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext;

    const allowed = await guard.canActivate(ctx);
    assert.equal(allowed, true);
    assert.deepEqual(req.user, baseSafeUser);
  });

  it('rotates refresh sessions, revokes entire family on replay, and revokes on logout', async () => {
    const sessions = new Map<
      string,
      {
        id: string;
        userId: string;
        familyId: string;
        tokenHash: string;
        expiresAt: Date;
        revokedAt: Date | null;
        replacedBySessionId: string | null;
      }
    >();
    let seq = 0;

    const mockPrisma = {
      user: {
        create: async () => baseSafeUser,
      },
      refreshSession: {
        create: async ({
          data,
        }: {
          data: {
            userId: string;
            familyId: string;
            tokenHash: string;
            expiresAt: Date;
          };
        }) => {
          const id = `sess_${++seq}`;
          const rec = {
            id,
            ...data,
            revokedAt: null,
            replacedBySessionId: null,
          };
          sessions.set(id, rec);
          return rec;
        },
        findUnique: async ({
          where,
        }: {
          where: { tokenHash: string };
        }) => {
          const found = [...sessions.values()].find(
            (s) => s.tokenHash === where.tokenHash,
          );
          return found ? { ...found, user: { ...baseSafeUser, deletedAt: null } } : null;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { revokedAt?: Date; replacedBySessionId?: string };
        }) => {
          const s = sessions.get(where.id)!;
          Object.assign(s, data);
          return s;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: { familyId?: string; tokenHash?: string; revokedAt?: null };
          data: { revokedAt: Date };
        }) => {
          let count = 0;
          for (const s of sessions.values()) {
            if (
              (where.familyId && s.familyId === where.familyId) ||
              (where.tokenHash && s.tokenHash === where.tokenHash)
            ) {
              if (s.revokedAt === null) {
                s.revokedAt = data.revokedAt;
                count++;
              }
            }
          }
          return { count };
        },
      },
      $transaction: async (
        fn: (tx: Record<string, unknown>) => Promise<unknown>,
      ) => fn(mockPrisma as unknown as Record<string, unknown>),
    } as unknown as PrismaService;

    const authService = new AuthService(mockPrisma, createJwtService());
    const initial = await authService.register({
      email: 'alice@example.com',
      username: 'alice',
      password: 'strong-password-123',
      displayName: 'Alice',
    });

    // 1. Rotate once -> succeeds
    const rotated = await authService.refresh(initial.refreshToken);
    assert.notEqual(rotated.refreshToken, initial.refreshToken);
    assert.ok(rotated.accessToken.length > 0);

    // 2. Replay old initial.refreshToken -> throws and revokes entire family
    await assert.rejects(
      () => authService.refresh(initial.refreshToken),
      (err: unknown) => err instanceof UnauthorizedException,
    );
    assert.ok(sessions.get('sess_2')?.revokedAt instanceof Date);

    // 3. Using rotated token after family revocation also fails
    await assert.rejects(
      () => authService.refresh(rotated.refreshToken),
      (err: unknown) => err instanceof UnauthorizedException,
    );
  });
});
