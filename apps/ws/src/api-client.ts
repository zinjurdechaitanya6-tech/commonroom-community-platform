export interface SafeUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatarKey: string | null;
}

export interface RoomAccessResult {
  allowed: true;
  roomId: string;
  workspaceId: string;
  type: 'PUBLIC_CHANNEL' | 'PRIVATE_CHANNEL' | 'DM';
  isArchived: boolean;
}

export interface CreatedMessage {
  id: string;
  roomId: string;
  authorId: string | null;
  type: 'TEXT' | 'IMAGE' | 'FILE';
  body: string | null;
  createdAt: string;
  updatedAt: string;
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
}

export interface CreateMessagePayload {
  type?: 'TEXT' | 'IMAGE' | 'FILE';
  body?: string;
  attachmentIds?: string[];
}

export interface ApiClient {
  getMe(token: string): Promise<SafeUser>;
  verifyRoomAccess(roomId: string, token: string): Promise<RoomAccessResult>;
  createMessage(
    roomId: string,
    token: string,
    payload: CreateMessagePayload,
  ): Promise<CreatedMessage>;
}

export class HttpApiClient implements ApiClient {
  constructor(private readonly baseUrl: string) {}

  async getMe(token: string): Promise<SafeUser> {
    const data = await this.request<{ user: SafeUser }>('/auth/me', {
      method: 'GET',
      token,
    });
    return data.user;
  }

  async verifyRoomAccess(
    roomId: string,
    token: string,
  ): Promise<RoomAccessResult> {
    return this.request<RoomAccessResult>(
      `/rooms/${encodeURIComponent(roomId)}/access`,
      {
        method: 'GET',
        token,
      },
    );
  }

  async createMessage(
    roomId: string,
    token: string,
    payload: CreateMessagePayload,
  ): Promise<CreatedMessage> {
    return this.request<CreatedMessage>(
      `/rooms/${encodeURIComponent(roomId)}/messages`,
      {
        method: 'POST',
        token,
        body: payload,
      },
    );
  }

  private async request<T>(
    path: string,
    options: { method: string; token: string; body?: unknown },
  ): Promise<T> {
    const url = `${this.baseUrl.replace(/\/$/, '')}${path}`;
    const response = await fetch(url, {
      method: options.method,
      headers: {
        Authorization: `Bearer ${options.token}`,
        ...(options.body !== undefined
          ? { 'Content-Type': 'application/json' }
          : {}),
      },
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });

    if (!response.ok) {
      let errorMessage = `API request failed with status ${response.status}`;
      try {
        const errBody = (await response.json()) as {
          message?: string | string[];
        };
        if (typeof errBody.message === 'string') {
          errorMessage = errBody.message;
        } else if (Array.isArray(errBody.message)) {
          errorMessage = errBody.message.join(', ');
        }
      } catch {
        // Ignore JSON parse error and use default message
      }
      throw new Error(errorMessage);
    }

    return (await response.json()) as T;
  }
}
