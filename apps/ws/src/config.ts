import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

export interface WsConfig {
  port: number;
  corsOrigins: string[];
  redisUrl: string;
  apiUrl: string;
  jwtSecret: string;
  presenceTtlSeconds: number;
  typingTtlSeconds: number;
}

export function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== '*');
}

export function loadConfig(): WsConfig {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('JWT_SECRET environment variable is required');
  }

  return {
    port: Number(process.env.PORT ?? 3002),
    corsOrigins: parseCorsOrigins(process.env.WS_CORS_ORIGINS),
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    apiUrl: process.env.API_URL ?? 'http://localhost:3001',
    jwtSecret,
    presenceTtlSeconds: Number(process.env.PRESENCE_TTL_SECONDS ?? 60),
    typingTtlSeconds: Number(process.env.TYPING_TTL_SECONDS ?? 5),
  };
}
