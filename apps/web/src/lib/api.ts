import type {
  AuthResponse,
  Category,
  ChatMessage,
  CommentItem,
  FileAttachment,
  PaginatedResponse,
  PostItem,
  RoomSummary,
  SafeUser,
  Tag,
  VoteDirection,
  WorkspaceSummary,
} from './types';

export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:3002';

export const CSRF_COOKIE_NAME = 'commonroom_csrf';

export function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const prefix = `${encodeURIComponent(name)}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

type AuthCallbacks = {
  onRefresh?: (bundle: AuthResponse) => void;
  onClear?: () => void;
};

let authCallbacks: AuthCallbacks = {};
let refreshInFlight: Promise<AuthResponse> | null = null;

export function setAuthCallbacks(callbacks: AuthCallbacks): void {
  authCallbacks = callbacks;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function parseErrorMessage(response: Response): Promise<string> {
  let message = `Request failed (${response.status})`;
  try {
    const err = (await response.json()) as { message?: string | string[] };
    if (typeof err.message === 'string') {
      message = err.message;
    } else if (Array.isArray(err.message)) {
      message = err.message.join(', ');
    }
  } catch {
    // Ignore JSON parse error
  }
  return message;
}

async function performRefresh(): Promise<AuthResponse> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    const csrf = getCookie(CSRF_COOKIE_NAME);
    if (!csrf) {
      throw new ApiError(401, 'No active session');
    }

    const url = `${API_URL.replace(/\/$/, '')}/auth/refresh`;
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-CSRF-Token': csrf,
      },
    });

    if (!response.ok) {
      authCallbacks.onClear?.();
      throw new ApiError(response.status, await parseErrorMessage(response));
    }

    const bundle = (await response.json()) as AuthResponse;
    authCallbacks.onRefresh?.(bundle);
    return bundle;
  })();

  try {
    return await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    headers?: Record<string, string>;
    _retried?: boolean;
  } = {},
): Promise<T> {
  const url = `${API_URL.replace(/\/$/, '')}${path}`;
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(options.headers ?? {}),
    },
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });

  if (
    response.status === 401 &&
    !options._retried &&
    options.token &&
    !path.startsWith('/auth/')
  ) {
    try {
      const refreshed = await performRefresh();
      return await apiRequest<T>(path, {
        ...options,
        token: refreshed.accessToken,
        _retried: true,
      });
    } catch {
      authCallbacks.onClear?.();
      throw new ApiError(401, 'Session expired. Please sign in again.');
    }
  }

  if (!response.ok) {
    throw new ApiError(response.status, await parseErrorMessage(response));
  }

  return (await response.json()) as T;
}

export const api = {
  login(input: { email: string; password: string }) {
    return apiRequest<AuthResponse>('/auth/login', {
      method: 'POST',
      body: input,
    });
  },

  register(input: {
    email: string;
    username: string;
    displayName: string;
    password: string;
  }) {
    return apiRequest<AuthResponse>('/auth/register', {
      method: 'POST',
      body: input,
    });
  },

  me(token: string) {
    return apiRequest<{ user: SafeUser }>('/auth/me', { token });
  },

  refresh() {
    return performRefresh();
  },

  async logout(): Promise<void> {
    const csrf = getCookie(CSRF_COOKIE_NAME);
    if (!csrf) return;
    try {
      await fetch(`${API_URL.replace(/\/$/, '')}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-CSRF-Token': csrf,
        },
      });
    } catch {
      // Ignore network/session errors on logout
    }
  },

  listWorkspaces(token: string) {
    return apiRequest<WorkspaceSummary[]>('/workspaces', { token });
  },

  createWorkspace(
    token: string,
    input: { name: string; slug?: string; description?: string },
  ) {
    return apiRequest<WorkspaceSummary>('/workspaces', {
      method: 'POST',
      token,
      body: input,
    });
  },

  listCategories(token: string, workspaceId: string) {
    return apiRequest<Category[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/categories`,
      { token },
    );
  },

  listTags(token: string, workspaceId: string) {
    return apiRequest<Tag[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/tags`,
      { token },
    );
  },

  listPosts(
    token: string,
    workspaceId: string,
    params: {
      page?: number;
      limit?: number;
      categoryId?: string;
      tagId?: string;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.categoryId) qs.set('categoryId', params.categoryId);
    if (params.tagId) qs.set('tagId', params.tagId);
    const query = qs.toString();
    return apiRequest<PaginatedResponse<PostItem>>(
      `/workspaces/${encodeURIComponent(workspaceId)}/posts${query ? `?${query}` : ''}`,
      { token },
    );
  },

  getPost(token: string, postId: string) {
    return apiRequest<PostItem>(`/posts/${encodeURIComponent(postId)}`, {
      token,
    });
  },

  createPost(
    token: string,
    workspaceId: string,
    input: {
      title: string;
      contentMd: string;
      categoryId: string;
      tagIds?: string[];
      attachmentIds?: string[];
    },
  ) {
    return apiRequest<PostItem>(
      `/workspaces/${encodeURIComponent(workspaceId)}/posts`,
      {
        method: 'POST',
        token,
        body: input,
      },
    );
  },

  presignUpload(
    token: string,
    workspaceId: string,
    input: {
      filename: string;
      mimeType: string;
      sizeBytes: number;
      roomId?: string;
    },
  ) {
    return apiRequest<{
      file: FileAttachment;
      uploadUrl: string;
      method: 'PUT';
      headers: Record<string, string>;
    }>(`/workspaces/${encodeURIComponent(workspaceId)}/files/presign`, {
      method: 'POST',
      token,
      body: input,
    });
  },

  completeUpload(token: string, workspaceId: string, fileId: string) {
    return apiRequest<FileAttachment>(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}/complete`,
      {
        method: 'POST',
        token,
      },
    );
  },

  getDownloadUrl(token: string, workspaceId: string, fileId: string) {
    return apiRequest<{
      fileId: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      downloadUrl: string;
    }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/files/${encodeURIComponent(fileId)}/download`,
      { token },
    );
  },

  async uploadFile(
    token: string,
    workspaceId: string,
    file: File,
    roomId?: string,
  ): Promise<FileAttachment> {
    const presigned = await this.presignUpload(token, workspaceId, {
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      ...(roomId ? { roomId } : {}),
    });

    const putRes = await fetch(presigned.uploadUrl, {
      method: presigned.method,
      headers: presigned.headers,
      body: file,
    });

    if (!putRes.ok) {
      throw new ApiError(putRes.status, 'Object storage upload failed');
    }

    return this.completeUpload(token, workspaceId, presigned.file.id);
  },

  votePost(token: string, postId: string, direction: VoteDirection) {
    return apiRequest<{
      postId: string;
      score: number;
      viewerVote: VoteDirection | null;
    }>(`/posts/${encodeURIComponent(postId)}/votes`, {
      method: 'POST',
      token,
      body: { direction },
    });
  },

  removePostVote(token: string, postId: string) {
    return apiRequest<{
      deleted: boolean;
      postId: string;
      score: number;
      viewerVote: VoteDirection | null;
    }>(`/posts/${encodeURIComponent(postId)}/votes`, {
      method: 'DELETE',
      token,
    });
  },

  listComments(token: string, postId: string, page = 1, limit = 100) {
    return apiRequest<PaginatedResponse<CommentItem>>(
      `/posts/${encodeURIComponent(postId)}/comments?page=${page}&limit=${limit}`,
      { token },
    );
  },

  createComment(
    token: string,
    postId: string,
    input: { body: string; parentId?: string },
  ) {
    return apiRequest<CommentItem>(
      `/posts/${encodeURIComponent(postId)}/comments`,
      {
        method: 'POST',
        token,
        body: input,
      },
    );
  },

  voteComment(token: string, commentId: string, direction: VoteDirection) {
    return apiRequest<{
      commentId: string;
      score: number;
      viewerVote: VoteDirection | null;
    }>(`/comments/${encodeURIComponent(commentId)}/votes`, {
      method: 'POST',
      token,
      body: { direction },
    });
  },

  removeCommentVote(token: string, commentId: string) {
    return apiRequest<{
      deleted: boolean;
      commentId: string;
      score: number;
      viewerVote: VoteDirection | null;
    }>(`/comments/${encodeURIComponent(commentId)}/votes`, {
      method: 'DELETE',
      token,
    });
  },

  listRooms(token: string, workspaceId: string) {
    return apiRequest<RoomSummary[]>(
      `/workspaces/${encodeURIComponent(workspaceId)}/rooms`,
      { token },
    );
  },

  listRoomMessages(token: string, roomId: string, page = 1, limit = 50) {
    return apiRequest<PaginatedResponse<ChatMessage>>(
      `/rooms/${encodeURIComponent(roomId)}/messages?page=${page}&limit=${limit}`,
      { token },
    );
  },
};
