import crypto from 'node:crypto';
import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import type {
  AuthResponse,
  JwtPayload,
  SafeUserProfile,
} from './types/auth.types';

const SAFE_USER_SELECT = {
  id: true,
  email: true,
  username: true,
  displayName: true,
  avatarKey: true,
  bio: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface IssuedAuthBundle extends AuthResponse {
  refreshToken: string;
  csrfToken: string;
  refreshTtlMs: number;
}

function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

@Injectable()
export class AuthService {
  private readonly refreshTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    configService?: ConfigService,
  ) {
    const days = Number(configService?.get<string>('REFRESH_TTL_DAYS', '7') ?? '7');
    this.refreshTtlMs = days * 24 * 60 * 60 * 1000;
  }

  async register(dto: RegisterDto): Promise<IssuedAuthBundle> {
    const passwordHash = await argon2.hash(dto.password, {
      type: argon2.argon2id,
    });

    let user: SafeUserProfile;
    try {
      user = await this.prisma.user.create({
        data: {
          email: dto.email,
          username: dto.username,
          passwordHash,
          displayName: dto.displayName,
        },
        select: SAFE_USER_SELECT,
      });
    } catch (error: unknown) {
      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException('Email or username already in use');
      }
      throw error;
    }

    return this.issueBundle(user);
  }

  async login(dto: LoginDto): Promise<IssuedAuthBundle> {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: {
        ...SAFE_USER_SELECT,
        passwordHash: true,
        deletedAt: true,
      },
    });

    if (!user || user.deletedAt !== null) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isValid = await argon2.verify(user.passwordHash, dto.password);
    if (!isValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const safeUser: SafeUserProfile = {
      id: user.id,
      email: user.email,
      username: user.username,
      displayName: user.displayName,
      avatarKey: user.avatarKey,
      bio: user.bio,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };

    return this.issueBundle(safeUser);
  }

  async refresh(rawRefreshToken: string): Promise<IssuedAuthBundle> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException('Missing refresh token');
    }

    const tokenHash = hashOpaqueToken(rawRefreshToken);
    const session = await this.prisma.refreshSession.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: {
            ...SAFE_USER_SELECT,
            deletedAt: true,
          },
        },
      },
    });

    if (!session || session.user.deletedAt !== null) {
      throw new UnauthorizedException('Invalid refresh session');
    }

    // Replay detection: a revoked refresh token was reused -> revoke entire family
    if (session.revokedAt !== null) {
      await this.prisma.refreshSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token reuse detected');
    }

    if (session.expiresAt <= new Date()) {
      await this.prisma.refreshSession.update({
        where: { id: session.id },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh session expired');
    }

    const nextRawToken = crypto.randomBytes(32).toString('base64url');
    const nextTokenHash = hashOpaqueToken(nextRawToken);
    const nextExpiresAt = new Date(Date.now() + this.refreshTtlMs);

    await this.prisma.$transaction(async (tx) => {
      const nextSession = await tx.refreshSession.create({
        data: {
          userId: session.userId,
          familyId: session.familyId,
          tokenHash: nextTokenHash,
          expiresAt: nextExpiresAt,
        },
        select: { id: true },
      });

      await tx.refreshSession.update({
        where: { id: session.id },
        data: {
          revokedAt: new Date(),
          replacedBySessionId: nextSession.id,
        },
      });
    });

    const safeUser: SafeUserProfile = {
      id: session.user.id,
      email: session.user.email,
      username: session.user.username,
      displayName: session.user.displayName,
      avatarKey: session.user.avatarKey,
      bio: session.user.bio,
      createdAt: session.user.createdAt,
      updatedAt: session.user.updatedAt,
    };

    const accessToken = await this.signAccessToken(safeUser.id);
    const csrfToken = crypto.randomBytes(24).toString('base64url');

    return {
      accessToken,
      user: safeUser,
      refreshToken: nextRawToken,
      csrfToken,
      refreshTtlMs: this.refreshTtlMs,
    };
  }

  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return;
    const tokenHash = hashOpaqueToken(rawRefreshToken);
    await this.prisma.refreshSession.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueBundle(user: SafeUserProfile): Promise<IssuedAuthBundle> {
    const accessToken = await this.signAccessToken(user.id);
    const refreshToken = crypto.randomBytes(32).toString('base64url');
    const csrfToken = crypto.randomBytes(24).toString('base64url');
    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + this.refreshTtlMs);

    await this.prisma.refreshSession.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: hashOpaqueToken(refreshToken),
        expiresAt,
      },
    });

    return {
      accessToken,
      user,
      refreshToken,
      csrfToken,
      refreshTtlMs: this.refreshTtlMs,
    };
  }

  private async signAccessToken(userId: string): Promise<string> {
    const payload: JwtPayload = { sub: userId };
    return this.jwtService.signAsync(payload);
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'P2002'
    );
  }
}
