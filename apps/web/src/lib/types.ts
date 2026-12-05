export type WorkspaceRole = 'ADMIN' | 'MOD' | 'MEMBER';
export type VoteDirection = 'UP' | 'DOWN';
export type RoomType = 'PUBLIC_CHANNEL' | 'PRIVATE_CHANNEL' | 'DM';

export interface SafeUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatarKey: string | null;
  bio: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthResponse {
  accessToken: string;
  user: SafeUser;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  role: WorkspaceRole;
  createdAt: string;
}

export interface Category {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  description: string | null;
  position: number;
}

export interface Tag {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
}

export interface FileAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  status: 'PENDING' | 'READY' | 'FAILED';
}

export interface PostItem {
  id: string;
  workspaceId: string;
  categoryId: string;
  authorId: string | null;
  title: string;
  contentMd: string;
  isPinned: boolean;
  isLocked: boolean;
  createdAt: string;
  updatedAt: string;
  category: { id: string; name: string; slug: string };
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
  tags: Array<{ id: string; name: string; slug: string }>;
  attachments?: FileAttachment[];
  score: number;
  viewerVote: VoteDirection | null;
  counts: { comments: number; votes: number };
}

export interface CommentItem {
  id: string;
  postId: string;
  authorId: string | null;
  parentId: string | null;
  body: string;
  createdAt: string;
  updatedAt: string;
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
  score: number;
  viewerVote: VoteDirection | null;
  counts: { replies: number; votes: number };
}

export interface PaginatedResponse<T> {
  items: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface RoomSummary {
  id: string;
  workspaceId: string;
  type: RoomType;
  name: string | null;
  slug: string | null;
  description: string | null;
  isArchived: boolean;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  authorId: string | null;
  type: 'TEXT' | 'IMAGE' | 'FILE';
  body: string | null;
  createdAt: string;
  updatedAt: string;
  attachments?: FileAttachment[];
  author: {
    id: string;
    username: string;
    displayName: string;
    avatarKey: string | null;
  } | null;
}
