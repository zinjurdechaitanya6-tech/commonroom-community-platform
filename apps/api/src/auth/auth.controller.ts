import crypto from 'node:crypto';
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  RateLimit,
  RateLimitGuard,
} from '../common/rate-limit/rate-limit.guard';
import { AuthService, type IssuedAuthBundle } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import {
  type AuthenticatedRequest,
  JwtAuthGuard,
} from './guards/jwt-auth.guard';
import type { AuthResponse, SafeUserProfile } from './types/auth.types';

export const REFRESH_COOKIE_NAME = 'commonroom_refresh';
export const CSRF_COOKIE_NAME = 'commonroom_csrf';

function assertCsrfValid(req: Request): void {
  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
  const headerToken = req.headers['x-csrf-token'];

  if (
    typeof cookieToken !== 'string' ||
    typeof headerToken !== 'string' ||
    cookieToken.length === 0
  ) {
    throw new ForbiddenException('Missing CSRF token');
  }

  const a = Buffer.from(cookieToken, 'utf8');
  const b = Buffer.from(headerToken, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ForbiddenException('Invalid CSRF token');
  }

  const origin = req.headers.origin;
  const rawAllowed = process.env.CORS_ORIGINS;
  if (origin && rawAllowed) {
    const allowed = rawAllowed
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== '*');
    if (allowed.length > 0 && !allowed.includes(origin)) {
      throw new ForbiddenException('Invalid request origin');
    }
  }
}

function setSessionCookies(res: Response, bundle: IssuedAuthBundle): void {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie(REFRESH_COOKIE_NAME, bundle.refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/auth',
    maxAge: bundle.refreshTtlMs,
  });
  res.cookie(CSRF_COOKIE_NAME, bundle.csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: bundle.refreshTtlMs,
  });
}

function clearSessionCookies(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, { path: '/auth' });
  res.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
}

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @UseGuards(RateLimitGuard)
  @RateLimit({ keyPrefix: 'auth:register', max: 10, windowMs: 60_000, scope: 'ip' })
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const bundle = await this.authService.register(dto);
    setSessionCookies(res, bundle);
    return { accessToken: bundle.accessToken, user: bundle.user };
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ keyPrefix: 'auth:login', max: 10, windowMs: 60_000, scope: 'ip' })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    const bundle = await this.authService.login(dto);
    setSessionCookies(res, bundle);
    return { accessToken: bundle.accessToken, user: bundle.user };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResponse> {
    assertCsrfValid(req);
    const rawRefresh = req.cookies?.[REFRESH_COOKIE_NAME];
    const bundle = await this.authService.refresh(rawRefresh);
    setSessionCookies(res, bundle);
    return { accessToken: bundle.accessToken, user: bundle.user };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ loggedOut: true }> {
    assertCsrfValid(req);
    const rawRefresh = req.cookies?.[REFRESH_COOKIE_NAME];
    await this.authService.logout(rawRefresh);
    clearSessionCookies(res);
    return { loggedOut: true };
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@Req() req: AuthenticatedRequest): { user: SafeUserProfile } {
    return { user: req.user };
  }
}
