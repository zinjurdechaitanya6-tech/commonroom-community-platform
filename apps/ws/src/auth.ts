import jwt from 'jsonwebtoken';
import type { Socket } from 'socket.io';
import type { ApiClient } from './api-client';

export interface AuthenticatedSocketData {
  userId: string;
  token: string;
}

export async function verifySocketToken(
  token: unknown,
  jwtSecret: string,
  apiClient: ApiClient,
): Promise<AuthenticatedSocketData> {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new Error('Unauthorized');
  }

  let decoded: jwt.JwtPayload | string;
  try {
    decoded = jwt.verify(token, jwtSecret);
  } catch {
    throw new Error('Unauthorized');
  }

  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.sub !== 'string' ||
    decoded.sub.trim().length === 0
  ) {
    throw new Error('Unauthorized');
  }

  // Verify the user still exists and is not soft-deleted via apps/api
  let user;
  try {
    user = await apiClient.getMe(token);
  } catch {
    throw new Error('Unauthorized');
  }

  if (!user || user.id !== decoded.sub) {
    throw new Error('Unauthorized');
  }

  return {
    userId: decoded.sub,
    token,
  };
}

export function createAuthMiddleware(jwtSecret: string, apiClient: ApiClient) {
  return async (socket: Socket, next: (err?: Error) => void): Promise<void> => {
    try {
      const token = socket.handshake.auth?.token;
      const authData = await verifySocketToken(token, jwtSecret, apiClient);
      socket.data.userId = authData.userId;
      socket.data.token = authData.token;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  };
}
